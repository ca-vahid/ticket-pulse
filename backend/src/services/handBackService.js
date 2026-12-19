/**
 * Back from the other team, and reopens nobody picks up (8 Dec 2026).
 *
 * The case: an IT agent handed a ticket over to another team (closed,
 * unassigned, `handed_over_to` set). Days later the REQUESTER wrote to IT on
 * that thread with a new request. "Reopen on requester reply" reopened it,
 * the reopen cleared the hand-over marker, and the ticket sat Open and
 * unassigned: the workflow tells only the assignee, and no assignment run
 * starts on a reopen.
 *
 * Words: this is a ticket RETURNED FROM a team (history row
 * `returned_from_team`). It is not an assignee's "hand-back" (an agent giving a
 * ticket back to the queue, ticketHandBackService), which is another thing.
 *
 * Owner decisions (8 Dec 2026):
 *  1. A return (someone who is not the other team and not one of our agents
 *     writes to us on a ticket whose hand-over was still in effect, and the
 *     ticket reopens) is recorded as a `returned_from_team` history row and
 *     goes back to the agent who handed it over, when they are active here and
 *     not away at the next working moment (assigneeAwayService, the pickers'
 *     rule) — only if nobody has the ticket by then (one conditional write).
 *     Otherwise it goes to the normal AI assignment run. The agent it went back
 *     to is alerted (agentAlertService.sendHandBackAlert), with the "Looks like
 *     a new request" reason when the reply reads as one. The give-back is a
 *     normal assignment for everything internal (ticket.assigned webhook, SSE,
 *     history, workflows); the workflows it starts keep the requester side out
 *     of the mail they send at that moment (suppressRequesterMail), and the
 *     generic Teams "assigned" card is skipped for that agent (they get the
 *     alert instead). When the agent cannot take it AND no AI run will assign
 *     it (pipeline off, dry-run, or auto-assign off), the workspace's
 *     coordinators (else its active admins) get the same alert with "Nobody
 *     has it yet", once per message each.
 *     A reply that only answers the hand-over notice ("thanks, got it") counts
 *     as a return too: the reopen workflow decided it reopens, and an open
 *     ticket with nobody on it is exactly the gap this closes.
 *  2. Any reopen caused by a requester reply that leaves the ticket with no
 *     one assigned is sent to the assignment run (trigger 'requester_reopen',
 *     assignment-only: no category change unless it has none, no priority,
 *     type or noise verdicts), once per reopen, under the workspace's pipeline
 *     settings. Never for noise, grouped, merged or duplicate copies, or
 *     onboarding families.
 *
 * Ordering. The reopen clears the marker inside the status write (whatever
 * reopened it). So the hand-over is read from what was true when the reply
 * ARRIVED: the mail intake puts it on the reply event (extra.handOverAtArrival);
 * the event's own ticket row (hydrated before the workflows ran) has it too.
 * When neither does (a FreshService copy that reopened before its reply
 * synced), the hand-over history row stands in, only for a reopen in the last
 * RECENT_REOPEN_MS, done by a workflow or the FreshService sync (not a person),
 * that nobody has claimed. The work runs after the reopen
 * (requesterReplyFollowUp, after the workflows; or the engine, for a reopen
 * that came after a Wait step).
 *
 * After a Wait step the event comes from the run's stored AUDIT copy, where
 * e-mail-looking strings are '[redacted-email]' and fromEmail became
 * hasFromEmail. So addresses are read from the database (the thread entry's
 * actorEmail, the ticket's handed_over_by), never trusted from `extra`; a
 * writer whose address cannot be read is unknown, and an unknown writer is
 * never a return.
 *
 * Known gap (left as is, 8 Dec 2026): a FreshService-born ticket whose reopen
 * workflow waits (a Wait step) reopens through the FreshService write-back
 * (applyFsBornStatusWriteback → updateFsTicket), not the engine's own status
 * write, so the engine's after-Wait hook does not fire for it, and the first
 * pass found it still closed: no return, no assignment run for that reply.
 *
 * Duplicates. ONE return per hand-over, across instances: an insert-if-absent
 * claim on app_settings (unique key per ticket and hand-over time), taken
 * before the new-request model call; a second reply gets no second row, alert
 * or assignment. One assignment run per reopen (the row with the reply stamp,
 * a row since the reopen, the open-run check, runPipeline's own dedupe). An
 * in-process set covers two copies of one event at once. Never throws.
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { TICKET_ORIGIN, ticketDisplayRef } from '../utils/ticketOrigin.js';
import { RETURNED_FROM_TEAM_ACTIVITY, RETURNED_ACTIVITY_TYPES } from '../utils/handBackMarker.js';

export { RETURNED_FROM_TEAM_ACTIVITY };
export const REOPEN_ASSIGNMENT_ACTIVITY = 'reopen_sent_for_assignment';
export const REOPEN_TRIGGER_SOURCE = 'requester_reopen';
export const HAND_BACK_ACTOR = Object.freeze({ name: 'Ticket Pulse (back from team)', email: null, role: 'automation', technicianId: null });
/** The history fallback only trusts a reopen this recent. */
export const RECENT_REOPEN_MS = 30 * 60 * 1000;
/** Clock skew between the reply's own time and the reopen it caused. */
const REPLY_BEFORE_REOPEN_SLACK_MS = 2 * 60 * 1000;
/** Who may have done the reopen the history fallback trusts: automation, not a person. */
const AUTOMATIC_REOPEN_KINDS = Object.freeze(['workflow', 'system', 'freshservice_sync', 'freshservice', 'reconcile']);
const EXCERPT_CHARS = 300;
const TERMINAL = ['Resolved', 'Closed'];
const REMOVED = ['Deleted', 'Spam'];
const MERGE_LINKS = ['duplicate_of', 'merged_into'];

const soft = (fn, fallback = null) => Promise.resolve().then(fn).catch(() => fallback);
/** A bare lower-case address, or '' (a redacted or missing value is ''). */
export const bareEmail = (value) => {
  const match = String(value || '').match(/[^\s<>"',;[\]]+@[^\s<>"',;[\]]+\.[^\s<>"',;[\]]+/);
  return match ? match[0].toLowerCase() : '';
};
/** A name that is not a redaction marker. */
const plainName = (value) => {
  const text = String(value || '').trim();
  return text && !/\[redacted-/i.test(text) ? text : '';
};
/** "Mon 14 Dec" from 'yyyy-MM-dd' (a calendar day, no zone shift). */
const calendarDay = (dateStr) => {
  const d = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', '');
};
/** One alert per message: the entry, else the reply stamp, else the history row. */
const alertKey = ({ entryId = null, stamp = null, rowId = null, now = new Date() } = {}) => {
  if (entryId !== null && entryId !== undefined) return `entry:${entryId}`;
  if (stamp) return String(stamp);
  return `handback:${rowId ?? new Date(now).getTime()}`;
};
const iso = (value) => {
  if (!value) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
};

export const CLAIM_PREFIX = 'returned_from_team:';
/** Claims older than this are tidied away (the knowledge-digest precedent). */
export const CLAIM_KEEP_MS = 7 * 86400e3;
/** A claim this young with no row yet: its holder is still at work. Older: it gave up or crashed. */
export const CLAIM_GRACE_MS = 2 * 60 * 1000;

/**
 * The claim key: one return per ticket and hand-over (app_settings.key,
 * VarChar(100)). The SAME in every detection path: the hand-over's own
 * history row id (`handed_over` activity), resolved for the marker, the
 * arrival copy and the history fallback alike; the marker's time only when a
 * hand-over has no history row at all (then no fallback can see it either).
 */
export function returnClaimKey(ticketId, { handOverActivityId = null, handedOverAt = null } = {}) {
  if (Number.isInteger(Number(handOverActivityId)) && Number(handOverActivityId) > 0) {
    return `${CLAIM_PREFIX}t${Number(ticketId)}:h${Number(handOverActivityId)}`;
  }
  const at = handedOverAt ? new Date(handedOverAt).getTime() : NaN;
  return `${CLAIM_PREFIX}t${Number(ticketId)}:at${Number.isFinite(at) ? at : 'unknown'}`;
}

/**
 * The hand-over in effect when the reply arrived, from the event alone. Pure.
 * extra.handOverAtArrival (mail intake) first, then the event's ticket row
 * (only while it was closed: a hand-over whose close failed is not in effect).
 * A redacted `by` never wins over the ticket's own handed_over_by.
 * { teamLabel, handedOverBy, handedOverAt, source } or null.
 */
export function handOverFromEvent({ before = null, statusBaseBefore = null, extra = null } = {}) {
  const arrival = extra?.handOverAtArrival;
  if (arrival && plainName(arrival.to)) {
    return {
      teamLabel: plainName(arrival.to),
      handedOverBy: bareEmail(arrival.by) || bareEmail(before?.handedOverBy) || null,
      handedOverAt: iso(arrival.at) || iso(before?.handedOverAt),
      source: 'arrival',
    };
  }
  if (String(before?.handedOverTo || '').trim() && TERMINAL.includes(statusBaseBefore)) {
    return {
      teamLabel: String(before.handedOverTo).trim(), handedOverBy: bareEmail(before.handedOverBy) || null, handedOverAt: iso(before.handedOverAt), source: 'event_ticket',
    };
  }
  return null;
}

/**
 * What a FreshService-born give-back write really did. Pure.
 *   'assigned'      the ticket now belongs to `techId`;
 *   'raced'         someone else has it (refused, or theirs by now);
 *   'not_assigned'  nothing changed hands (imported history left as it is,
 *                   no change written) — nobody has it;
 *   'family_kept'   a family parent: it stays with the Comings & Goings owner.
 */
export function giveBackResult(res, techId) {
  if (!res) return 'not_assigned';
  // QA 12-18 #4: a family parent stays with the Comings & Goings owner.
  if (res.skipped === 'family_parent') return 'family_kept';
  if (res.raced) return 'raced';
  if (res.skipped === 'freshservice_off_imported') return 'not_assigned';
  const owner = res.assignedTechId ?? null;
  if (owner !== null && Number(owner) === Number(techId)) return 'assigned';
  if (owner !== null) return 'raced';
  return 'not_assigned';
}

/** The note on the assignment and the history row: "Back from Example Team: Alex Example wrote to IT". */
export function handBackNote({ teamLabel, writerName, workspaceName }) {
  return `Back from ${teamLabel || 'the other team'}: ${writerName || 'the requester'} wrote to ${workspaceName || 'this team'}`;
}

// The ticket page's line reads the rows this service writes (pure, in utils).
export { handBackFromActivities } from '../utils/handBackMarker.js';

class HandBackService {
  constructor() {
    this._inFlight = new Set();
  }

  /**
   * Was this reply a return from the other team? Read-only. Call it with the
   * event's ticket row (as it was before the workflows ran). Returns
   * { teamLabel, handedOverBy, handedOverAt, source, writer: { email, name, kind }, entryId }
   * or null: no hand-over in effect, the writer is the other team or one of our
   * agents, or the writer cannot be told (unknown writer → never a return).
   */
  async detect({ before = null, statusBaseBefore = null, extra = null, now = new Date() } = {}) {
    try {
      if (!before?.id || !before?.workspaceId) return null;
      const e = extra || {};
      if (e.isSurveyResponse === true || e.senderIsAgent === true || e.forwardedBy) return null;
      // The hand-over first (no extra read on an ordinary ticket); the entry
      // only once there is one to check it against.
      let entry;
      const loadEntry = async () => {
        if (entry === undefined) entry = await this._replyEntry(before.id, e);
        return entry;
      };
      const hand = handOverFromEvent({ before, statusBaseBefore, extra: e }) || await this._handOverFromHistory(before, now, loadEntry);
      if (!hand) return null;
      await loadEntry();
      if (!hand.handOverActivityId || !hand.handedOverBy) {
        // The hand-over's own history row: its id keys the claim (the same in
        // every path), and it names who handed it over.
        const over = await this._latestHandOver(before.id);
        if (!hand.handOverActivityId) hand.handOverActivityId = over?.id ?? null;
        if (!hand.handedOverBy) hand.handedOverBy = bareEmail(over?.details?.actorEmail) || null;
      }
      const writer = await this._writer(before, e, hand, entry);
      if (!writer) return null;
      return { ...hand, writer, entryId: entry?.id ?? e.entryId ?? null };
    } catch (err) {
      logger.warn(`Back-from-team check failed for ticket ${before?.id} (non-fatal): ${err.message}`);
      return null;
    }
  }

  /** The reply's thread entry (by entryId, else externalEntryId), or null. Addresses come from here. */
  async _replyEntry(ticketId, extra = {}) {
    const select = { id: true, occurredAt: true, actorEmail: true, actorName: true, authorType: true, rawPayload: true };
    const id = Number(extra?.entryId);
    if (Number.isInteger(id) && id > 0) {
      const row = await soft(() => prisma.ticketThreadEntry.findFirst({ where: { id, ticketId: Number(ticketId) }, select }));
      if (row) return row;
    }
    const ext = plainName(extra?.externalEntryId);
    if (ext) return soft(() => prisma.ticketThreadEntry.findFirst({ where: { ticketId: Number(ticketId), externalEntryId: ext }, select }));
    return null;
  }

  /**
   * The order-robust fallback: the marker is already gone (the reopen came
   * first), so the latest hand-over row stands in — only when the ticket
   * reopened in the last RECENT_REOPEN_MS, after that hand-over; the reopen
   * was done by automation (a workflow, Ticket Pulse, the FreshService sync —
   * not a person, who would have taken the ticket back themselves); the reply
   * itself was written before that reopen (it caused it); the hand-over really
   * closed the ticket; and no return has been recorded since.
   */
  async _handOverFromHistory(before, now, loadEntry) {
    if (String(before.handedOverTo || '').trim()) return null;
    const row = await soft(() => prisma.ticket.findUnique({
      where: { id: Number(before.id) }, select: { handedOverTo: true, reopenedAt: true },
    }));
    if (!row || String(row.handedOverTo || '').trim() || !row.reopenedAt) return null;
    const reopenedAt = new Date(row.reopenedAt).getTime();
    if (!Number.isFinite(reopenedAt) || new Date(now).getTime() - reopenedAt > RECENT_REOPEN_MS) return null;
    const entry = await loadEntry();
    const wroteAt = entry?.occurredAt ? new Date(entry.occurredAt).getTime() : NaN;
    if (!Number.isFinite(wroteAt) || wroteAt > reopenedAt + REPLY_BEFORE_REOPEN_SLACK_MS) return null;
    const over = await this._latestHandOver(before.id);
    if (!over) return null;
    const d = over.details && typeof over.details === 'object' ? over.details : {};
    if (d.closed === false || d.markerCleared === true) return null;
    if (new Date(over.performedAt).getTime() > reopenedAt) return null;
    if (!(await this._reopenedAutomatically(before, over.performedAt))) return null;
    const claimed = await soft(() => prisma.ticketActivity.findFirst({
      where: { ticketId: Number(before.id), activityType: { in: [...RETURNED_ACTIVITY_TYPES] }, performedAt: { gte: over.performedAt } },
      select: { id: true },
    }));
    if (claimed) return null;
    return {
      teamLabel: d.teamLabel || null, handedOverBy: bareEmail(d.actorEmail) || null, handedOverAt: iso(over.performedAt), source: 'history',
      handOverActivityId: over.id ?? null,
    };
  }

  /** The ticket's latest `handed_over` history row ({ id, performedAt, performedBy, details }), or null. */
  async _latestHandOver(ticketId) {
    return soft(() => prisma.ticketActivity.findFirst({
      where: { ticketId: Number(ticketId), activityType: 'handed_over' },
      orderBy: { performedAt: 'desc' },
      select: { id: true, performedAt: true, performedBy: true, details: true },
    }));
  }

  /**
   * Was the latest move back to an open status since `since` made by
   * automation? The status history row says who: a workflow's update
   * (workflow_updated_ticket, or status_changed with actorKind workflow /
   * system) or the FreshService sync (actorKind freshservice_sync / reconcile)
   * whose FreshService actor is not one of our agents. A person's reopen, or
   * no row at all, is not trusted.
   */
  async _reopenedAutomatically(before, since) {
    const rows = await soft(() => prisma.ticketActivity.findMany({
      where: {
        ticketId: Number(before.id),
        activityType: { in: ['status_changed', 'workflow_updated_ticket', 'fs_write_back'] },
        performedAt: { gte: new Date(since) },
      },
      orderBy: { performedAt: 'desc' },
      take: 10,
      select: { activityType: true, details: true },
    }), []);
    const { default: statusService } = await import('./statusService.js');
    for (const r of rows || []) {
      const d = r?.details && typeof r.details === 'object' ? r.details : {};
      const to = d.newStatus || d.changes?.status?.to || null;
      if (!to) continue;
      const base = await soft(() => statusService.resolveBaseStatus(before.workspaceId, to));
      if (!base || TERMINAL.includes(base)) continue; // not the reopen
      if (r.activityType === 'workflow_updated_ticket') return true;
      const kind = String(d.actorKind || '').toLowerCase();
      if (!AUTOMATIC_REOPEN_KINDS.includes(kind)) return false;
      if ((kind === 'freshservice_sync' || kind === 'freshservice') && d.actorFsId) {
        const agent = await soft(() => prisma.technician.findFirst({
          where: { workspaceId: Number(before.workspaceId), freshserviceId: BigInt(d.actorFsId) }, select: { id: true },
        }));
        if (agent) return false; // an agent reopened it in FreshService
      }
      return true;
    }
    return false;
  }

  /**
   * Who wrote, and whether it counts: { email, name, kind } or null (the other
   * team, one of our agents, or nobody we can name). The address comes from the
   * thread entry (actorEmail, its on-behalf-of); `extra` only when it carries a
   * real address (never after a Wait, where it is redacted). An empty or
   * non-address sender is UNKNOWN — never assumed to be the requester.
   */
  async _writer(before, extra, hand, entry = null) {
    if (entry && entry.authorType === 'agent') return null;
    const raw = entry?.rawPayload && typeof entry.rawPayload === 'object' ? entry.rawPayload : {};
    const from = bareEmail(entry?.actorEmail) || bareEmail(extra.from) || bareEmail(extra.fromEmail);
    const onBehalf = bareEmail(raw.onBehalfOf?.email) || bareEmail(extra.onBehalfOf);
    const address = from || onBehalf;
    if (!address) return null;
    const requester = before.requester?.email !== undefined ? before.requester : (before.requesterId
      ? await soft(() => prisma.requester.findUnique({ where: { id: before.requesterId }, select: { name: true, email: true } }))
      : null);
    const requesterEmail = bareEmail(requester?.email);
    const isRequester = Boolean(requesterEmail) && (from === requesterEmail || onBehalf === requesterEmail);
    const name = plainName(entry?.actorName) || plainName(extra.fromName) || (isRequester ? plainName(requester?.name) : '') || address;
    if (isRequester) return { email: requesterEmail, name, kind: 'requester' };
    // The receiving team (its address, or a member on a ticket handed over to it).
    const { default: teamForwardService } = await import('./teamForwardService.js');
    const partner = await soft(() => teamForwardService.partnerForTicketAddress(before.workspaceId, { handedOverTo: hand.teamLabel }, address));
    if (partner) return null;
    // One of our own agents.
    const agent = await soft(() => prisma.technician.findFirst({
      where: { workspaceId: Number(before.workspaceId), isActive: true, email: { equals: address, mode: 'insensitive' } },
      select: { id: true },
    }));
    if (agent) return null;
    return { email: address, name, kind: 'other' };
  }

  /**
   * The ticket now, if this reply reopened it and it is still open:
   * { ticket } or { skipped }.
   */
  async _openAfterReopen(before, statusBaseBefore, hand) {
    const ticket = await prisma.ticket.findFirst({
      where: { id: Number(before.id), workspaceId: Number(before.workspaceId) },
      select: {
        id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true, status: true,
        assignedTechId: true, isNoise: true, noiseRuleMatched: true, triageMode: true, reopenedAt: true, handedOverTo: true,
        groupId: true, internalGroupId: true,
      },
    });
    if (!ticket) return { skipped: 'ticket_not_found' };
    const { default: statusService } = await import('./statusService.js');
    const baseNow = await soft(() => statusService.resolveBaseStatus(ticket.workspaceId, ticket.status));
    if (!baseNow || TERMINAL.includes(baseNow) || REMOVED.includes(ticket.status)) return { skipped: 'not_open' };
    // The reply reopened it (the history fallback is itself a recent reopen).
    const reopened = TERMINAL.includes(statusBaseBefore) || hand?.source === 'history';
    if (!reopened) return { skipped: 'not_a_reopen' };
    return { ticket };
  }

  /**
   * Claim this return: ONE per ticket and hand-over, across instances. An
   * insert into app_settings under returnClaimKey (its unique key) — a second
   * reply, or a second instance, loses the insert. Only when the ticket is
   * open after this reply reopened it. Call before the new-request model call.
   * Returns true (ours), false (already claimed by another reply or
   * instance), or null (not claimed: the ticket is not open after a reopen,
   * or the claim could not be written — handled as a plain reopen, never as a
   * second return).
   */
  async claim({ before = null, statusBaseBefore = null, handBack = null, now = new Date() } = {}) {
    if (!before?.id || !handBack) return null;
    try {
      const open = await this._openAfterReopen(before, statusBaseBefore, handBack);
      if (!open.ticket) return null;
      await prisma.appSettings.create({
        data: {
          key: returnClaimKey(before.id, handBack),
          value: JSON.stringify({ ticketId: Number(before.id), entryId: handBack.entryId ?? null, claimedAt: new Date(now).toISOString() }),
          description: 'Back from the other team: one return per hand-over (handBackService)',
        },
      });
      // Old claims are tidied away (never shown as settings either: settingsRepository.getAll).
      Promise.resolve()
        .then(() => prisma.appSettings.deleteMany({
          where: { key: { startsWith: CLAIM_PREFIX }, updatedAt: { lt: new Date(new Date(now).getTime() - CLAIM_KEEP_MS) } },
        }))
        .catch(() => {});
      return true;
    } catch (err) {
      if (err?.code === 'P2002') {
        logger.info(`Ticket ${before.id}: a return for this hand-over is already handled; this reply adds nothing`);
        return false;
      }
      logger.warn(`Ticket ${before.id}: return claim not written (${err.message}); handled as a plain reopen`);
      return null;
    }
  }

  /**
   * After a requester reply reopened a ticket (the workflows ran). Never
   * throws. `handBack` = detect()'s answer (detected here when undefined),
   * with `claimed` when the caller already claimed it; `newRequest` = the
   * new-request check's answer; `ownerAway` = the owner-away reroute's answer
   * (it already sent the ticket for assignment).
   */
  async afterReplyReopen({
    before = null, statusBaseBefore = null, stamp = null, extra = null, handBack, newRequest = null, ownerAway = null, now = new Date(),
  } = {}) {
    const ticketId = Number(before?.id);
    const workspaceId = Number(before?.workspaceId);
    if (!ticketId || !workspaceId) return { skipped: 'no_ticket' };
    const e = extra || {};
    if (e.isSurveyResponse === true || e.senderIsAgent === true) return { skipped: 'not_a_requester_reply' };
    // The claim is settled BEFORE the per-ticket gate, and a claim this call
    // holds is let go again whenever no returned_from_team row gets written
    // (busy ticket, not open, error) — a claim is never left without its row.
    let hand = null;
    let ownClaim = false;
    let rowWritten = false;
    let gated = false;
    try {
      hand = handBack === undefined ? await this.detect({ before, statusBaseBefore, extra: e, now }) : handBack;
      if (hand && hand.claimed === undefined) {
        hand = { ...hand, claimed: await this.claim({ before, statusBaseBefore, handBack: hand, now }) };
      }
      ownClaim = hand?.claimed === true;
      if (hand && hand.claimed === false) {
        // Another reply (or instance) holds this hand-over's claim. Done if its
        // row is there; still at work if the claim is fresh; otherwise it gave
        // up without a row: this reply is a plain reopen.
        if (await this._returnRecorded(ticketId, hand)) return { skipped: 'already_returned' };
        if (await this._claimFresh(ticketId, hand, now)) return { skipped: 'return_in_progress' };
        hand = null;
      }
      // The claim could not be written: a plain reopen, never a second return.
      if (hand && hand.claimed !== true) hand = null;
      // Not a return and the ticket was not closed when the reply came: no
      // reopen to follow up, and no read of the ticket at all.
      if (!hand && !TERMINAL.includes(statusBaseBefore)) return { skipped: 'not_a_reopen' };
      if (this._inFlight.has(ticketId)) return { skipped: 'in_progress' };
      this._inFlight.add(ticketId);
      gated = true;
      const open = await this._openAfterReopen(before, statusBaseBefore, hand);
      if (!open.ticket) return { skipped: open.skipped };
      if (hand) {
        const out = await this._handBack(open.ticket, hand, { stamp, extra: e, newRequest, now });
        rowWritten = out?.rowWritten === true || out?.skipped === 'duplicate';
        return out;
      }
      return await this._unassignedReopen(open.ticket, { stamp, ownerAway, now });
    } catch (err) {
      logger.warn(`Reopen follow-up failed for ticket ${ticketId} (non-fatal): ${err.message}`);
      return { skipped: 'error', error: err.message };
    } finally {
      if (gated) this._inFlight.delete(ticketId);
      if (ownClaim && !rowWritten) await this.releaseClaim(ticketId, hand);
    }
  }

  /** Let a claim go (nothing was recorded under it). Never throws. */
  async releaseClaim(ticketId, hand) {
    if (!hand) return;
    await soft(() => prisma.appSettings.deleteMany({ where: { key: returnClaimKey(ticketId, hand) } }));
    logger.info(`Ticket ${ticketId}: return claim released (no return was recorded under it)`);
  }

  /** Is a return already recorded for this hand-over (its row id, else a row since the hand-over)? */
  async _returnRecorded(ticketId, hand) {
    const rows = await soft(() => prisma.ticketActivity.findMany({
      where: {
        ticketId: Number(ticketId),
        activityType: { in: [...RETURNED_ACTIVITY_TYPES] },
        ...(hand.handedOverAt ? { performedAt: { gte: new Date(hand.handedOverAt) } } : {}),
      },
      orderBy: { id: 'desc' },
      take: 10,
      select: { details: true },
    }), null);
    if (rows === null) return true; // unreadable: assume the holder did its work (never a double return)
    if (!hand.handOverActivityId) return rows.length > 0;
    return rows.some((r) => Number(r?.details?.handOverActivityId) === Number(hand.handOverActivityId) || r?.details?.handOverActivityId === undefined);
  }

  /** Was this hand-over's claim taken less than CLAIM_GRACE_MS ago (its holder still at work)? */
  async _claimFresh(ticketId, hand, now = new Date()) {
    const row = await soft(() => prisma.appSettings.findUnique({ where: { key: returnClaimKey(ticketId, hand) }, select: { value: true, updatedAt: true } }));
    if (!row) return false; // released meanwhile: nobody holds it
    let at = row.updatedAt ? new Date(row.updatedAt).getTime() : NaN;
    try { at = new Date(JSON.parse(row.value)?.claimedAt).getTime() || at; } catch { /* the row's own time */ }
    return !Number.isFinite(at) || new Date(now).getTime() - at < CLAIM_GRACE_MS;
  }

  /** A history row of these types for this reply already (by entry id or reply stamp)? */
  async _alreadyFor(ticketId, types, { entryId = null, stamp = null, since = null } = {}) {
    const rows = await soft(() => prisma.ticketActivity.findMany({
      where: { ticketId, activityType: { in: [].concat(types) }, performedAt: { gte: new Date(Date.now() - 30 * 86400e3) } },
      orderBy: { id: 'desc' },
      take: 20,
      select: { performedAt: true, details: true },
    }), []);
    return (rows || []).some((r) => {
      const d = r?.details && typeof r.details === 'object' ? r.details : {};
      if (entryId !== null && entryId !== undefined && Number(d.entryId) === Number(entryId)) return true;
      if (stamp && d.replyStamp === String(stamp)) return true;
      return Boolean(since) && new Date(r.performedAt).getTime() >= new Date(since).getTime();
    });
  }

  async _workspaceName(workspaceId) {
    const ws = await soft(() => prisma.workspace.findUnique({ where: { id: Number(workspaceId) }, select: { name: true } }));
    return String(ws?.name || '').trim() || null;
  }

  /** The agent who handed it over, if they can have it back: { tech } or { reason }. */
  async _handerFor(workspaceId, email) {
    const address = bareEmail(email);
    if (!address) return { reason: 'hander_unknown' };
    const tech = await soft(() => prisma.technician.findFirst({
      where: { workspaceId: Number(workspaceId), email: { equals: address, mode: 'insensitive' } },
      select: { id: true, name: true, email: true, isActive: true },
    }));
    if (!tech) return { reason: 'hander_unknown' };
    // Active team members only: assignable-only people (another team's) are not given work automatically.
    if (tech.isActive !== true) return { reason: 'hander_inactive', tech };
    const { default: assigneeAwayService } = await import('./assigneeAwayService.js');
    const away = await soft(() => assigneeAwayService.forTechnician(workspaceId, tech.id));
    if (away) return { reason: 'hander_away', tech, away };
    return { tech };
  }

  /**
   * Give it back: the normal assignment path, only while nobody has the
   * ticket (one conditional write for a Ticket Pulse ticket; a fresh read just
   * before the FreshService write for a FreshService one). Every internal
   * signal fires; the workflows it starts keep the requester side out of the
   * mail they send at that moment, and the Teams "assigned" card is skipped for
   * this agent (they get the alert). Returns 'assigned' | 'raced'.
   */
  async _giveBack(ticket, tech, note) {
    const { default: ticketService } = await import('./ticketService.js');
    const quiet = { suppressRequesterMail: true, handBackAlertTo: tech.id };
    if (ticket.origin === TICKET_ORIGIN.TICKETPULSE) {
      const res = await ticketService.assignTicket(ticket.id, ticket.workspaceId, tech.id, HAND_BACK_ACTOR, {
        ...quiet, onlyIfUnassigned: true, auditNote: note,
      });
      // QA 12-18 #4: a family parent stays with the Comings & Goings owner (nothing moved).
      if (res?.skipped === 'family_parent') return 'family_kept';
      return res?.raced ? 'raced' : 'assigned';
    }
    // FreshService-born (adopted or not): updateFsTicket refuses when someone
    // has it already (onlyIfUnassigned, also through the adopted path's
    // assignTicket), and says what it really did — read, never assumed.
    const res = await ticketService.updateFsTicket(ticket.id, ticket.workspaceId, { assignedTechId: tech.id }, HAND_BACK_ACTOR, {
      ...quiet, onlyIfUnassigned: true, auditDetails: { note },
    });
    return giveBackResult(res, tech.id);
  }

  async _handBack(ticket, hand, { stamp, extra, newRequest, now }) {
    const ref = ticketDisplayRef(ticket);
    const entryId = hand.entryId ?? extra.entryId ?? null;
    if (await this._alreadyFor(ticket.id, RETURNED_ACTIVITY_TYPES, { entryId, stamp })) return { handBack: true, skipped: 'duplicate' };
    const workspaceName = await this._workspaceName(ticket.workspaceId);
    const hander = await this._handerFor(ticket.workspaceId, hand.handedOverBy);
    const note = handBackNote({ teamLabel: hand.teamLabel, writerName: hand.writer.name, workspaceName });
    let plan;
    if (ticket.assignedTechId) plan = 'already_assigned';
    else if (hander.reason) plan = 'sent_for_assignment';
    else plan = 'assigned_back';

    // The record comes before any change: it is also the once-per-message marker.
    const { default: ticketActivityRepository } = await import('./ticketActivityRepository.js');
    const row = await ticketActivityRepository.create({
      ticketId: ticket.id,
      activityType: RETURNED_FROM_TEAM_ACTIVITY,
      performedBy: hand.writer.name,
      performedAt: now,
      details: {
        note,
        teamLabel: hand.teamLabel,
        fromName: hand.writer.name,
        fromEmail: hand.writer.email,
        writerKind: hand.writer.kind,
        entryId,
        ...(stamp ? { replyStamp: String(stamp) } : {}),
        handedOverBy: hand.handedOverBy,
        handedOverByName: hander.tech?.name || null,
        handedOverAt: hand.handedOverAt,
        handOverActivityId: hand.handOverActivityId ?? null,
        workspaceName,
        detectedFrom: hand.source,
        outcome: plan,
        ...(hander.reason ? { notGivenBack: hander.reason } : {}),
        ...(hander.away?.backOn ? { handerBackOn: hander.away.backOn } : {}),
        actorKind: 'system',
      },
    });
    const setOutcome = (patch) => (row?.id
      ? soft(() => prisma.ticketActivity.update({ where: { id: row.id }, data: { details: { ...(row.details || {}), ...patch } } }))
      : null);

    const out = {
      handBack: true, outcome: plan, rowWritten: true, ...(hander.reason ? { notGivenBack: hander.reason } : {}),
    };
    if (plan === 'assigned_back') {
      try {
        const done = await this._giveBack(ticket, hander.tech, note);
        if (done === 'family_kept') {
          // QA 12-18 #4: a family parent is kept with the Comings & Goings owner — not given back, nobody alerted.
          out.outcome = 'family_parent_kept';
          await setOutcome({ outcome: 'family_parent_kept' });
        } else if (done === 'raced') {
          // Somebody took it meanwhile: theirs. Nothing moved, nobody alerted.
          out.outcome = 'already_assigned';
          out.raced = true;
          await setOutcome({ outcome: 'already_assigned', raced: true });
        } else if (done === 'not_assigned') {
          // The write did not give it an owner (an imported FreshService ticket
          // left as it is, …): nobody has it — the assignment run, else the coordinators.
          out.outcome = 'sent_for_assignment';
          out.notGivenBack = 'not_writable';
        } else {
          out.assignedTechId = hander.tech.id;
          await setOutcome({ outcome: 'assigned_back', assignedTechId: hander.tech.id, assignedTechName: hander.tech.name || null });
        }
      } catch (err) {
        logger.warn(`${ref}: return could not go back to ${hander.tech.name || hander.tech.id} (${err.message}); sending it for assignment`);
        out.outcome = 'sent_for_assignment';
        out.assignFailed = err.message;
        out.notGivenBack = 'assign_failed';
      }
    }
    if (out.outcome === 'sent_for_assignment') {
      const never = await this._neverAutoAssign(ticket);
      const run = never ? { outcome: never, live: false } : await this._queueForAssignment(ticket);
      out.assignment = run.outcome;
      // Nobody will have it: the agent cannot take it, and no AI run will
      // assign it (pipeline off, dry-run, auto-assign off — the review queue —
      // or no run started). The workspace's coordinators (else its admins) are
      // told instead, once per message.
      const willAssign = run.live === true && ['queued', 'open_run_exists'].includes(run.outcome);
      if (!willAssign) {
        out.coordinators = await this._alertCoordinators(ticket, hand, {
          entryId, stamp, newRequest, workspaceName, now, rowId: row?.id ?? null,
          handerName: hander.tech?.name || hand.handedOverBy || null,
          whyNotHander: this._whyNotHanderWords(out.notGivenBack || hander.reason, hander),
          handerEmail: hander.tech?.email || hand.handedOverBy || null,
        });
      }
      await setOutcome({
        outcome: 'sent_for_assignment',
        ...(out.notGivenBack ? { notGivenBack: out.notGivenBack } : {}),
        assignment: run.outcome,
        ...(out.coordinators ? { coordinatorsAlerted: out.coordinators.sent } : {}),
      });
    }

    if (out.outcome === 'assigned_back') {
      const { default: agentAlertService } = await import('./agentAlertService.js');
      out.alert = await agentAlertService.sendHandBackAlert({
        ...(await this._alertBody(ticket, hand, { entryId, newRequest, workspaceName })),
        technician: hander.tech,
        key: alertKey({ entryId, stamp, rowId: row?.id ?? null, now }),
      });
    }
    this._broadcast(ticket);
    logger.info(`${ref}: back from ${hand.teamLabel} (${hand.writer.kind} wrote); ${out.outcome}${out.notGivenBack ? ` (${out.notGivenBack})` : ''}`);
    return out;
  }

  /**
   * A requester-reopen assignment run finished WITHOUT giving the ticket an
   * owner (held for review: auto-assign off, a noise verdict, an excluded
   * group, an escalation hold …). For a ticket back from the other team whose
   * return was sent to that run, the coordinators (else admins) are told now
   * — once per message: the same per-person keys as the "nobody has it"
   * alert, so people who already heard are not told twice. Never throws.
   */
  async afterReopenRunOutcome({ ticketId, workspaceId, runId = null, decision = null, now = new Date() } = {}) {
    try {
      if (decision === 'auto_assigned') return { skipped: 'assigned' };
      const ticket = await prisma.ticket.findFirst({
        where: { id: Number(ticketId), workspaceId: Number(workspaceId) },
        select: {
          id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true, status: true,
          assignedTechId: true, handedOverTo: true, groupId: true, internalGroupId: true,
        },
      });
      if (!ticket || ticket.assignedTechId || String(ticket.handedOverTo || '').trim()) return { skipped: 'not_unowned' };
      const { default: statusService } = await import('./statusService.js');
      const base = await soft(() => statusService.resolveBaseStatus(ticket.workspaceId, ticket.status));
      if (!base || TERMINAL.includes(base) || REMOVED.includes(ticket.status)) return { skipped: 'not_open' };
      const row = await soft(() => prisma.ticketActivity.findFirst({
        where: { ticketId: ticket.id, activityType: { in: [...RETURNED_ACTIVITY_TYPES] } },
        orderBy: { performedAt: 'desc' },
        select: { id: true, performedAt: true, details: true },
      }));
      const d = row?.details && typeof row.details === 'object' ? row.details : null;
      if (!d || d.outcome !== 'sent_for_assignment') return { skipped: 'no_return_sent_for_assignment' };
      const over = await this._latestHandOver(ticket.id);
      if (over && new Date(over.performedAt).getTime() > new Date(row.performedAt).getTime()) return { skipped: 'handed_over_again' };
      const hand = {
        teamLabel: d.teamLabel || null,
        handedOverAt: d.handedOverAt || null,
        handedOverBy: d.handedOverBy || null,
        writer: { name: d.fromName || 'The requester', email: d.fromEmail || null, kind: d.writerKind || 'requester' },
      };
      const hander = { tech: d.handedOverByName ? { name: d.handedOverByName } : null, away: d.handerBackOn ? { backOn: d.handerBackOn } : null };
      const runWords = 'The assignment run held it for review instead of giving it an owner.';
      const coordinators = await this._alertCoordinators(ticket, hand, {
        entryId: d.entryId ?? null,
        stamp: d.replyStamp || null,
        newRequest: null,
        workspaceName: d.workspaceName || null,
        now,
        rowId: row.id,
        handerName: d.handedOverByName || d.handedOverBy || null,
        whyNotHander: [this._whyNotHanderWords(d.notGivenBack, hander), runWords].filter(Boolean).join(' '),
        handerEmail: d.handedOverBy || null,
      });
      await soft(() => prisma.ticketActivity.update({
        where: { id: row.id },
        data: {
          details: {
            ...d,
            runOutcome: { runId, decision },
            coordinatorsAlerted: Math.max(Number(d.coordinatorsAlerted) || 0, coordinators.sent),
          },
        },
      }));
      return { alerted: coordinators.sent, recipients: coordinators.recipients };
    } catch (err) {
      logger.warn(`Reopen-run outcome follow-up failed for ticket ${ticketId} (non-fatal): ${err.message}`);
      return { skipped: 'error', error: err.message };
    }
  }

  /** What every return alert says (the agent's and the coordinators'). */
  async _alertBody(ticket, hand, { entryId, newRequest, workspaceName }) {
    const text = await this._entryText(ticket.id, entryId);
    const { replyExcerpt } = await import('./handOverReplyNoticeService.js');
    return {
      ticket,
      writerName: hand.writer.name,
      teamLabel: hand.teamLabel,
      handedOverAt: hand.handedOverAt,
      excerpt: replyExcerpt(text, EXCERPT_CHARS),
      suggestion: newRequest?.suggested ? { reason: newRequest.reason || '' } : null,
      workspaceName,
    };
  }

  /** "Jordan Lee is away until Mon 14 Dec." and the like, for the coordinators' alert. */
  _whyNotHanderWords(reason, hander = {}) {
    const name = hander.tech?.name || 'The agent who handed it over';
    if (reason === 'hander_away') return `${name} is away${hander.away?.backOn ? ` until ${calendarDay(hander.away.backOn)}` : ''}.`;
    if (reason === 'hander_inactive') return `${name} is not active here any more.`;
    if (reason === 'assign_failed') return `It could not be given back to ${name}.`;
    if (reason === 'not_writable') return `It could not be given back to ${name}: the ticket could not be changed here.`;
    if (reason === 'hander_unknown') return 'Who handed it over is not one of this workspace\'s agents.';
    return null;
  }

  /**
   * Who hears when nobody has it: the workspace coordinators in force
   * (workspaceCoordinatorService — the same list urgent response and group
   * coordination fall back to), else the workspace's admins (workspace_access
   * role admin, as the Auto-help and report mails find them). Active
   * technicians only: an admin whose technician row here is inactive is left
   * out; an admin with no technician row here gets the e-mail alone. The agent
   * who could not take it is left out.
   * [{ id|null, name|null, email }]
   */
  async _coordinatorRecipients(workspaceId, { exclude = null } = {}) {
    const ws = Number(workspaceId);
    const skip = bareEmail(exclude);
    const keep = (people) => people.filter((p) => p?.email && bareEmail(p.email) !== skip);
    const { default: workspaceCoordinatorService } = await import('./workspaceCoordinatorService.js');
    const effective = await soft(() => workspaceCoordinatorService.getEffective(ws), null);
    const ids = Array.isArray(effective?.technicianIds) ? effective.technicianIds : [];
    if (ids.length) {
      const rows = await soft(() => prisma.technician.findMany({
        where: { workspaceId: ws, isActive: true, id: { in: ids } },
        select: { id: true, name: true, email: true },
      }), []);
      const people = keep(rows || []);
      if (people.length) return people;
    }
    const admins = await soft(() => prisma.workspaceAccess.findMany({
      where: { workspaceId: ws, role: 'admin' }, select: { email: true }, take: 20,
    }), []);
    const emails = [...new Set((admins || []).map((a) => bareEmail(a.email)).filter(Boolean))];
    if (!emails.length) return [];
    const techs = await soft(() => prisma.technician.findMany({
      where: { workspaceId: ws, email: { in: emails, mode: 'insensitive' } },
      select: { id: true, name: true, email: true, isActive: true },
    }), []);
    const byEmail = new Map((techs || []).map((t) => [bareEmail(t.email), t]));
    const people = [];
    for (const email of emails) {
      const tech = byEmail.get(email);
      if (tech && tech.isActive !== true) continue; // an inactive agent is not told
      people.push(tech ? { id: tech.id, name: tech.name, email: tech.email } : { id: null, name: null, email });
    }
    return keep(people);
  }

  /** The return alert to the coordinators (else admins), "Nobody has it yet". Once per message per person. */
  async _alertCoordinators(ticket, hand, {
    entryId, stamp, newRequest, workspaceName, now, rowId, handerName, whyNotHander, handerEmail,
  }) {
    const people = await this._coordinatorRecipients(ticket.workspaceId, { exclude: handerEmail });
    if (!people.length) {
      logger.warn(`${ticketDisplayRef(ticket)}: came back from ${hand.teamLabel}, nobody has it, and the workspace has no coordinator or admin to tell`);
      return { sent: 0, recipients: 0 };
    }
    const { default: agentAlertService } = await import('./agentAlertService.js');
    const body = await this._alertBody(ticket, hand, { entryId, newRequest, workspaceName });
    const base = alertKey({ entryId, stamp, rowId, now });
    let sent = 0;
    for (const person of people) {
      const res = await agentAlertService.sendHandBackAlert({
        ...body,
        technician: person,
        audience: 'coordinator',
        handerName,
        whyNotHander,
        key: `${base}:coordinator:${bareEmail(person.email)}`,
      });
      if (res?.sent) sent += 1;
    }
    return { sent, recipients: people.length };
  }

  /** Why an automatic assignment run is never started for this ticket, or null. */
  async _neverAutoAssign(ticket) {
    if (ticket.isNoise === true) return 'noise';
    if (String(ticket.noiseRuleMatched || '').startsWith('Grouped:')) return 'grouped_copy';
    const merged = await soft(() => prisma.ticketLink.findFirst({
      where: { ticketId: ticket.id, kind: { in: MERGE_LINKS } }, select: { id: true },
    }));
    if (merged) return 'merged_or_duplicate';
    const { default: ownerAwayRerouteService } = await import('./ownerAwayRerouteService.js');
    return (await soft(() => ownerAwayRerouteService.exemptionFor(ticket))) || null;
  }

  /** Reopened by a reply and nobody has it: send it to the assignment run, once per reopen. */
  async _unassignedReopen(ticket, { stamp, ownerAway, now }) {
    if (ownerAway?.rerouted) return { skipped: 'owner_away_rerouted' };
    if (ticket.assignedTechId) return { skipped: 'assigned' };
    const never = await this._neverAutoAssign(ticket);
    if (never) return { skipped: never };
    if (await this._alreadyFor(ticket.id, REOPEN_ASSIGNMENT_ACTIVITY, { stamp, since: ticket.reopenedAt || null })) return { skipped: 'already_sent' };

    const run = await this._queueForAssignment(ticket);
    if (run.outcome !== 'queued') return { skipped: run.outcome };
    const { default: ticketActivityRepository } = await import('./ticketActivityRepository.js');
    await soft(() => ticketActivityRepository.create({
      ticketId: ticket.id,
      activityType: REOPEN_ASSIGNMENT_ACTIVITY,
      performedBy: 'Ticket Pulse',
      performedAt: now,
      details: {
        note: 'Reopened by a reply with no one assigned; sent for assignment.',
        ...(stamp ? { replyStamp: String(stamp) } : {}),
        reopenedAt: iso(ticket.reopenedAt),
        triggerSource: REOPEN_TRIGGER_SOURCE,
        actorKind: 'system',
      },
    }));
    logger.info(`${ticketDisplayRef(ticket)}: reopened by a reply with no one assigned; sent for assignment`);
    return { sentForAssignment: true, outcome: run.outcome };
  }

  /**
   * One assignment run, like a new ticket's (runPipeline: business hours,
   * Shadow and auto-assign are the workspace's own). Not awaited: a run in
   * business hours calls the model. { outcome, live } — `live` = the run can
   * really give the ticket an owner: the pipeline is on, not in dry-run, and
   * auto-assign is on (otherwise it only lands in the review queue).
   */
  async _queueForAssignment(ticket) {
    try {
      const { default: assignmentRepository } = await import('./assignmentRepository.js');
      const cfg = await assignmentRepository.getConfig(ticket.workspaceId);
      if (!cfg?.isEnabled) return { outcome: 'pipeline_disabled', live: false };
      // Dry-run (dryRunMode, on unless switched off) decides but never applies;
      // auto-assign off parks the pick in the review queue for a person.
      const live = cfg.dryRunMode === false && cfg.autoAssign === true;
      const open = await assignmentRepository.getOpenPipelineRun(ticket.id);
      if (open) return { outcome: 'open_run_exists', runId: open.id, live };
      const { default: assignmentPipelineService } = await import('./assignmentPipelineService.js');
      assignmentPipelineService.runPipeline(ticket.id, ticket.workspaceId, REOPEN_TRIGGER_SOURCE)
        .catch((err) => logger.warn(`Reopen assignment run failed for ticket ${ticket.id}: ${err.message}`));
      return { outcome: 'queued', live };
    } catch (err) {
      logger.warn(`Reopen assignment run not started for ticket ${ticket.id}: ${err.message}`);
      return { outcome: 'failed', live: false };
    }
  }

  async _entryText(ticketId, entryId) {
    if (entryId === null || entryId === undefined) return '';
    const entry = await soft(() => prisma.ticketThreadEntry.findFirst({
      where: { id: Number(entryId), ticketId: Number(ticketId) },
      select: { bodyText: true, content: true, bodyHtml: true },
    }));
    return String(entry?.bodyText || entry?.content || String(entry?.bodyHtml || '').replace(/<[^>]*>/g, ' ') || '');
  }

  _broadcast(ticket) {
    import('../routes/sse.routes.js')
      .then(({ sseManager }) => sseManager?.broadcast?.('ticket-change', { action: 'update', workspaceId: ticket.workspaceId, ticketId: ticket.id }, ticket.workspaceId))
      .catch(() => {});
  }
}

const handBackService = new HandBackService();
export default handBackService;
