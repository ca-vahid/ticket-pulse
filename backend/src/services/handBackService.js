/**
 * Hand-backs, and reopens nobody picks up (8 Dec 2026).
 *
 * The case: an IT agent handed a ticket over to another team (closed,
 * unassigned, `handed_over_to` set). Days later the REQUESTER wrote to IT on
 * that thread with a new request. "Reopen on requester reply" reopened it,
 * the reopen cleared the hand-over marker, and the ticket sat Open and
 * unassigned: the workflow tells only the assignee, and no assignment run
 * starts on a reopen.
 *
 * Owner decisions (8 Dec 2026):
 *  1. A hand-back (someone who is not the other team and not one of our agents
 *     writes to us on a ticket whose hand-over was still in effect, and the
 *     ticket reopens) is recorded as a `handed_back` history row and goes back
 *     to the agent who handed it over, when they are active here and not away
 *     at the next working moment (assigneeAwayService, the pickers' rule).
 *     Otherwise it goes to the normal AI assignment run. The agent it went
 *     back to is alerted (agentAlertService.sendHandBackAlert), with the
 *     "Looks like a new request" reason when the reply reads as one. The
 *     give-back is a normal assignment for everything internal (ticket.assigned
 *     webhook, Teams card, SSE, history, workflows); only the workflows it
 *     starts are kept from mailing the requester side (suppressRequesterMail).
 *     When the agent cannot take it AND no AI run will assign it (pipeline
 *     off or dry-run), the workspace's coordinators (else its admins) get the
 *     same alert with "Nobody has it yet", once per message each.
 *  2. Any reopen caused by a requester reply that leaves the ticket with no
 *     one assigned is sent to the assignment run (trigger 'requester_reopen'),
 *     once per reopen, under the workspace's pipeline settings (enabled,
 *     Shadow, auto-assign: runPipeline decides). Never for noise, grouped,
 *     merged or duplicate copies, or onboarding families.
 *
 * Ordering. The reopen clears the marker inside the status write (whatever
 * reopened it). So the hand-over is read from what was true when the reply
 * ARRIVED: the mail intake puts it on the reply event (extra.handOverAtArrival);
 * the event's own ticket row (hydrated before the workflows ran) has it too.
 * When neither does (a FreshService copy that reopened before its reply
 * synced), the hand-over history row stands in, only for a reopen in the last
 * RECENT_REOPEN_MS that nobody has claimed. The work runs after the reopen
 * (requesterReplyFollowUp, after the workflows; or the engine, for a reopen
 * that came after a Wait step).
 *
 * Known gap (left as is, 8 Dec 2026): a FreshService-born ticket whose reopen
 * workflow waits (a Wait step) reopens through the FreshService write-back
 * (applyFsBornStatusWriteback → updateFsTicket), not the engine's own status
 * write, so the engine's after-Wait hook does not fire for it, and the first
 * pass found it still closed: no hand-back, no assignment run for that reply.
 *
 * Duplicates. One hand-back per message (the history row is written before
 * anything else and checked first, by entry id and reply stamp) and one
 * assignment run per reopen (the row with the reply stamp, a row since the
 * reopen, the open-run check, runPipeline's own dedupe). An in-process set
 * covers two copies of one event at once. Never throws.
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { TICKET_ORIGIN, ticketDisplayRef } from '../utils/ticketOrigin.js';
import { HANDED_BACK_ACTIVITY } from '../utils/handBackMarker.js';

export { HANDED_BACK_ACTIVITY };
export const REOPEN_ASSIGNMENT_ACTIVITY = 'reopen_sent_for_assignment';
export const REOPEN_TRIGGER_SOURCE = 'requester_reopen';
export const HAND_BACK_ACTOR = Object.freeze({ name: 'Ticket Pulse (hand-back)', email: null, role: 'automation', technicianId: null });
/** The history fallback only trusts a reopen this recent. */
export const RECENT_REOPEN_MS = 30 * 60 * 1000;
/** Clock skew between the reply's own time and the reopen it caused. */
const REPLY_BEFORE_REOPEN_SLACK_MS = 2 * 60 * 1000;
const EXCERPT_CHARS = 300;
const TERMINAL = ['Resolved', 'Closed'];
const REMOVED = ['Deleted', 'Spam'];
const MERGE_LINKS = ['duplicate_of', 'merged_into'];

const soft = (fn, fallback = null) => Promise.resolve().then(fn).catch(() => fallback);
export const bareEmail = (value) => {
  const match = String(value || '').match(/[^\s<>"',;]+@[^\s<>"',;]+/);
  return match ? match[0].toLowerCase() : '';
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

/**
 * The hand-over in effect when the reply arrived, from the event alone. Pure.
 * extra.handOverAtArrival (mail intake) first, then the event's ticket row
 * (only while it was closed: a hand-over whose close failed is not in effect).
 * { teamLabel, handedOverBy, handedOverAt, source } or null.
 */
export function handOverFromEvent({ before = null, statusBaseBefore = null, extra = null } = {}) {
  const arrival = extra?.handOverAtArrival;
  if (arrival && String(arrival.to || '').trim()) {
    return {
      teamLabel: String(arrival.to).trim(),
      handedOverBy: arrival.by || before?.handedOverBy || null,
      handedOverAt: iso(arrival.at) || iso(before?.handedOverAt),
      source: 'arrival',
    };
  }
  if (String(before?.handedOverTo || '').trim() && TERMINAL.includes(statusBaseBefore)) {
    return { teamLabel: String(before.handedOverTo).trim(), handedOverBy: before.handedOverBy || null, handedOverAt: iso(before.handedOverAt), source: 'event_ticket' };
  }
  return null;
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
   * Was this reply a hand-back? Read-only. Call it with the event's ticket row
   * (as it was before the workflows ran). Returns
   * { teamLabel, handedOverBy, handedOverAt, source, writer: { email, name, kind }, entryId }
   * or null: no hand-over in effect, or the writer is the other team or one of
   * our agents (their mail is not the requester coming back).
   */
  async detect({ before = null, statusBaseBefore = null, extra = null, now = new Date() } = {}) {
    try {
      if (!before?.id || !before?.workspaceId) return null;
      const e = extra || {};
      if (e.isSurveyResponse === true || e.senderIsAgent === true || e.forwardedBy) return null;
      const hand = handOverFromEvent({ before, statusBaseBefore, extra: e }) || await this._handOverFromHistory(before, now, e);
      if (!hand) return null;
      if (!hand.handedOverBy) {
        // Who handed it over is on the hand-over's own history row too.
        const over = await soft(() => prisma.ticketActivity.findFirst({
          where: { ticketId: Number(before.id), activityType: 'handed_over' },
          orderBy: { performedAt: 'desc' },
          select: { details: true },
        }));
        hand.handedOverBy = over?.details?.actorEmail || null;
      }
      const writer = await this._writer(before, e, hand);
      if (!writer) return null;
      return { ...hand, writer, entryId: e.entryId ?? null };
    } catch (err) {
      logger.warn(`Hand-back check failed for ticket ${before?.id} (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * The order-robust fallback: the marker is already gone (the reopen came
   * first), so the latest hand-over row stands in — only when the ticket
   * reopened in the last RECENT_REOPEN_MS, after that hand-over, the reply
   * itself was written before that reopen (it caused it: a reply that came
   * after someone reopened the ticket by hand is not a hand-back), the
   * hand-over really closed the ticket, and no hand-back has been recorded since.
   */
  async _handOverFromHistory(before, now, extra = {}) {
    if (String(before.handedOverTo || '').trim()) return null;
    const row = await soft(() => prisma.ticket.findUnique({
      where: { id: Number(before.id) }, select: { handedOverTo: true, reopenedAt: true },
    }));
    if (!row || String(row.handedOverTo || '').trim() || !row.reopenedAt) return null;
    const reopenedAt = new Date(row.reopenedAt).getTime();
    if (!Number.isFinite(reopenedAt) || new Date(now).getTime() - reopenedAt > RECENT_REOPEN_MS) return null;
    const entryWhere = extra?.entryId !== undefined && extra?.entryId !== null
      ? { id: Number(extra.entryId), ticketId: Number(before.id) }
      : (extra?.externalEntryId ? { ticketId: Number(before.id), externalEntryId: String(extra.externalEntryId) } : null);
    const entry = entryWhere ? await soft(() => prisma.ticketThreadEntry.findFirst({ where: entryWhere, select: { occurredAt: true } })) : null;
    const wroteAt = entry?.occurredAt ? new Date(entry.occurredAt).getTime() : NaN;
    if (!Number.isFinite(wroteAt) || wroteAt > reopenedAt + REPLY_BEFORE_REOPEN_SLACK_MS) return null;
    const over = await soft(() => prisma.ticketActivity.findFirst({
      where: { ticketId: Number(before.id), activityType: 'handed_over' },
      orderBy: { performedAt: 'desc' },
      select: { performedAt: true, performedBy: true, details: true },
    }));
    if (!over) return null;
    const d = over.details && typeof over.details === 'object' ? over.details : {};
    if (d.closed === false || d.markerCleared === true) return null;
    if (new Date(over.performedAt).getTime() > reopenedAt) return null;
    const claimed = await soft(() => prisma.ticketActivity.findFirst({
      where: { ticketId: Number(before.id), activityType: HANDED_BACK_ACTIVITY, performedAt: { gte: over.performedAt } },
      select: { id: true },
    }));
    if (claimed) return null;
    return {
      teamLabel: d.teamLabel || null, handedOverBy: d.actorEmail || null, handedOverAt: iso(over.performedAt), source: 'history',
    };
  }

  /** Who wrote, and whether it counts: { email, name, kind } or null (the other team, or our agent). */
  async _writer(before, extra, hand) {
    const from = bareEmail(extra.from || extra.fromEmail);
    const onBehalf = bareEmail(extra.onBehalfOf);
    const requester = before.requester || (before.requesterId
      ? await soft(() => prisma.requester.findUnique({ where: { id: before.requesterId }, select: { name: true, email: true } }))
      : null);
    const requesterEmail = bareEmail(requester?.email);
    const isRequester = Boolean(requesterEmail) && (from === requesterEmail || onBehalf === requesterEmail);
    const name = String(extra.fromName || '').trim() || (isRequester ? String(requester?.name || '').trim() : '') || from || 'The requester';
    if (isRequester || !from) {
      return { email: from || requesterEmail || null, name: name || 'The requester', kind: 'requester' };
    }
    // The receiving team (its address, or a member on a ticket handed over to it).
    const { default: teamForwardService } = await import('./teamForwardService.js');
    const partner = await soft(() => teamForwardService.partnerForTicketAddress(before.workspaceId, { handedOverTo: hand.teamLabel }, from));
    if (partner) return null;
    // One of our own agents.
    const agent = await soft(() => prisma.technician.findFirst({
      where: { workspaceId: Number(before.workspaceId), isActive: true, email: { equals: from, mode: 'insensitive' } },
      select: { id: true },
    }));
    if (agent) return null;
    return { email: from, name, kind: 'other' };
  }

  /**
   * After a requester reply reopened a ticket (the workflows ran). Never
   * throws. `handBack` = detect()'s answer (detected here when undefined);
   * `newRequest` = the new-request check's answer; `ownerAway` = the
   * owner-away reroute's answer (it already sent the ticket for assignment).
   */
  async afterReplyReopen({
    before = null, statusBaseBefore = null, stamp = null, extra = null, handBack, newRequest = null, ownerAway = null, now = new Date(),
  } = {}) {
    const ticketId = Number(before?.id);
    const workspaceId = Number(before?.workspaceId);
    if (!ticketId || !workspaceId) return { skipped: 'no_ticket' };
    const e = extra || {};
    if (e.isSurveyResponse === true || e.senderIsAgent === true) return { skipped: 'not_a_requester_reply' };
    if (this._inFlight.has(ticketId)) return { skipped: 'in_progress' };
    this._inFlight.add(ticketId);
    try {
      const hand = handBack === undefined ? await this.detect({ before, statusBaseBefore, extra: e, now }) : handBack;
      const ticket = await prisma.ticket.findFirst({
        where: { id: ticketId, workspaceId },
        select: {
          id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true, status: true,
          assignedTechId: true, isNoise: true, noiseRuleMatched: true, triageMode: true, reopenedAt: true, handedOverTo: true,
          groupId: true, internalGroupId: true,
        },
      });
      if (!ticket) return { skipped: 'ticket_not_found' };
      const { default: statusService } = await import('./statusService.js');
      const baseNow = await soft(() => statusService.resolveBaseStatus(workspaceId, ticket.status));
      if (!baseNow || TERMINAL.includes(baseNow) || REMOVED.includes(ticket.status)) return { skipped: 'not_open' };
      // The reply reopened it (the history fallback is itself a recent reopen).
      const reopened = TERMINAL.includes(statusBaseBefore) || hand?.source === 'history';
      if (!reopened) return { skipped: 'not_a_reopen' };
      if (hand) return await this._handBack(ticket, hand, { stamp, extra: e, newRequest, now });
      return await this._unassignedReopen(ticket, { stamp, ownerAway, now });
    } catch (err) {
      logger.warn(`Reopen follow-up failed for ticket ${ticketId} (non-fatal): ${err.message}`);
      return { skipped: 'error', error: err.message };
    } finally {
      this._inFlight.delete(ticketId);
    }
  }

  /** A history row of `type` for this reply already (by entry id or reply stamp)? */
  async _alreadyFor(ticketId, type, { entryId = null, stamp = null, since = null } = {}) {
    const rows = await soft(() => prisma.ticketActivity.findMany({
      where: { ticketId, activityType: type, performedAt: { gte: new Date(Date.now() - 30 * 86400e3) } },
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

  async _handBack(ticket, hand, { stamp, extra, newRequest, now }) {
    const ref = ticketDisplayRef(ticket);
    const entryId = hand.entryId ?? extra.entryId ?? null;
    if (await this._alreadyFor(ticket.id, HANDED_BACK_ACTIVITY, { entryId, stamp })) return { handBack: true, skipped: 'duplicate' };
    const workspaceName = await this._workspaceName(ticket.workspaceId);
    const hander = await this._handerFor(ticket.workspaceId, hand.handedOverBy);
    const note = handBackNote({ teamLabel: hand.teamLabel, writerName: hand.writer.name, workspaceName });
    let plan;
    if (ticket.assignedTechId) plan = 'already_assigned';
    else if (hander.reason) plan = 'sent_for_assignment';
    else plan = 'assigned_back';

    // The record comes first: it is also the once-per-message marker.
    const { default: ticketActivityRepository } = await import('./ticketActivityRepository.js');
    const row = await ticketActivityRepository.create({
      ticketId: ticket.id,
      activityType: HANDED_BACK_ACTIVITY,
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

    const out = { handBack: true, outcome: plan, ...(hander.reason ? { notGivenBack: hander.reason } : {}) };
    if (plan === 'assigned_back') {
      try {
        const { default: ticketService } = await import('./ticketService.js');
        // The normal assignment path. Every internal signal still fires (the
        // ticket.assigned webhook, the Teams assignment card, SSE, history,
        // workflows); suppressRequesterMail only keeps the workflows it starts
        // from mailing the requester side about it.
        if (ticket.origin === TICKET_ORIGIN.TICKETPULSE) {
          await ticketService.assignTicket(ticket.id, ticket.workspaceId, hander.tech.id, HAND_BACK_ACTOR, { suppressRequesterMail: true, auditNote: note });
        } else {
          await ticketService.updateFsTicket(ticket.id, ticket.workspaceId, { assignedTechId: hander.tech.id }, HAND_BACK_ACTOR, {
            suppressRequesterMail: true, auditDetails: { note },
          });
        }
        out.assignedTechId = hander.tech.id;
        await setOutcome({ outcome: 'assigned_back', assignedTechId: hander.tech.id, assignedTechName: hander.tech.name || null });
      } catch (err) {
        logger.warn(`${ref}: hand-back could not go back to ${hander.tech.name || hander.tech.id} (${err.message}); sending it for assignment`);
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
      // assign it (pipeline off, dry-run, or no run started). The workspace's
      // coordinators (else its admins) are told instead, once per message.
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
    logger.info(`${ref}: handed back by ${hand.writer.kind} ${hand.writer.email || hand.writer.name} (was with ${hand.teamLabel}); ${out.outcome}${out.notGivenBack ? ` (${out.notGivenBack})` : ''}`);
    return out;
  }

  /** What every hand-back alert says (the hander's and the coordinators'). */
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
    if (reason === 'hander_unknown') return 'Who handed it over is not one of this workspace\'s agents.';
    return null;
  }

  /**
   * Who hears when nobody has it: the workspace coordinators in force
   * (workspaceCoordinatorService — the same list urgent response and group
   * coordination fall back to), else the workspace's admins (workspace_access
   * role admin, as the Auto-help and report mails find them). Active
   * technicians only for coordinators; an admin without a technician row here
   * gets the e-mail alone. The agent who could not take it is left out.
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
      where: { workspaceId: ws, isActive: true, email: { in: emails, mode: 'insensitive' } },
      select: { id: true, name: true, email: true },
    }), []);
    const byEmail = new Map((techs || []).map((t) => [bareEmail(t.email), t]));
    return keep(emails.map((email) => byEmail.get(email) || { id: null, name: null, email }));
  }

  /** The hand-back alert to the coordinators (else admins), "Nobody has it yet". Once per message per person. */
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
   * business hours calls the model. { outcome }.
   */
  async _queueForAssignment(ticket) {
    try {
      const { default: assignmentRepository } = await import('./assignmentRepository.js');
      const cfg = await assignmentRepository.getConfig(ticket.workspaceId);
      if (!cfg?.isEnabled) return { outcome: 'pipeline_disabled', live: false };
      // Dry-run (dryRunMode, on unless switched off) decides but never applies the assignment.
      const live = cfg.dryRunMode === false;
      const open = await assignmentRepository.getOpenPipelineRun(ticket.id);
      if (open) return { outcome: 'open_run_exists', runId: open.id, live };
      const { default: assignmentPipelineService } = await import('./assignmentPipelineService.js');
      assignmentPipelineService.runPipeline(ticket.id, ticket.workspaceId, REOPEN_TRIGGER_SOURCE)
        .catch((err) => logger.warn(`Reopen assignment run failed for ticket ${ticket.id}: ${err.message}`));
      return { outcome: 'queued', live };
    } catch (err) {
      logger.warn(`Reopen assignment run not started for ticket ${ticket.id}: ${err.message}`);
      return { outcome: 'failed' };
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
