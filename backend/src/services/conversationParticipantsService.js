/**
 * "Everyone on the conversation" — the workflow recipient token
 * `conversation_participants` (DS hand-over relay, Dec 2026). Made for the
 * "Handed over to another team" notice: a requester wrote to IT with five
 * people in Cc, someone added a colleague on a reply-all, and the notice must
 * reach all of them, not only the ticket's original Cc list.
 *
 * Who is on it: the union of
 *   - the ticket's requester, To and Cc ("Also for") and reply Cc;
 *   - every PUBLIC thread entry's sender (actor_email) and its stored
 *     to_emails / cc_emails (raw_payload) — which is how a person added on a
 *     later reply-all is found. Private entries (internal notes, forwards,
 *     "Reply to <name>", partner-team notes) are left out: their recipients
 *     were never on the requester's conversation.
 *
 * Left out:
 *   - our own mailboxes in any workspace, their also-known-as addresses and
 *     `+tag` variants, the global sender and FreshService relay addresses
 *     (originalRecipientsService.ownMailboxAddresses / isOwnAddress);
 *   - the workspace's ACTIVE technicians (they see the ticket in the app); an
 *     inactive technician row is an ordinary person;
 *   - on a handed-over ticket, the hand-over team's shared address and its
 *     members' own addresses (they have the forward itself) — never the
 *     ticket's own requester;
 *   - automated addresses: no-reply / noreply / donotreply / do-not-reply,
 *     mailer-daemon, postmaster, and the workspace's machine-sender list;
 *   - an agent's "taken off the Cc", until an agent adds them back
 *     (originalRecipientsService.agentRemovedFromHistory);
 *   - repeats (lowercase). At most MAX_PARTICIPANTS (the engine's 25-recipient
 *     cap); the engine trims further so one e-mail stays within it.
 *
 * Fails safe: when our mailbox list, the technician check, the "taken off
 * the Cc" history or (on a handed-over ticket) the hand-over team cannot be
 * read, nobody is reached (an empty list with
 * `unavailable` naming the check). Never throws. Without a ticket id, or in
 * the editor's Preview (event.source 'preview', its sample ticket), the list
 * is empty.
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import {
  agentRemovedFromHistory, bareAddress, isOwnAddress, ownMailboxAddresses,
} from './originalRecipientsService.js';

export const MAX_PARTICIPANTS = 25;
const ENTRY_ROWS = 1000;
const HISTORY_ROWS = 200;
export const AUTOMATED_ADDRESS = /(^|[._+-])(mailer-daemon|postmaster|no-?reply|donotreply|do-not-reply)([._+-][^@]*)?@/i;

const listOf = (v) => (Array.isArray(v) ? v : []);
const objOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/**
 * Every address on the conversation, as given (bare, lowercase, no repeats,
 * in first-seen order): requester, ticket To/Cc/reply Cc, then each public
 * entry's sender, To and Cc, oldest entry first.
 */
export function conversationCandidates(ticket, entries = []) {
  const seen = new Set();
  const out = [];
  const add = (raw) => {
    const address = bareAddress(raw);
    if (!address || seen.has(address)) return;
    seen.add(address);
    out.push(address);
  };
  add(ticket?.requester?.email || ticket?.requesterEmail);
  for (const a of listOf(ticket?.toEmails)) add(a);
  for (const a of listOf(ticket?.ccEmails)) add(a);
  for (const a of listOf(ticket?.replyCcEmails)) add(a);
  const ordered = [...listOf(entries)].sort((x, y) => new Date(x?.occurredAt || 0).getTime() - new Date(y?.occurredAt || 0).getTime());
  for (const entry of ordered) {
    if (!entry || entry.isPrivate === true || String(entry.visibility || '').toLowerCase() === 'private') continue;
    const raw = objOf(entry.rawPayload);
    add(entry.actorEmail);
    for (const a of listOf(raw.to_emails)) add(a);
    for (const a of listOf(raw.cc_emails)) add(a);
  }
  return out;
}

/**
 * The pure filter. Returns { list, leftOff } with counts per reason.
 * `own`: our mailbox addresses; `agents`: technician addresses (Set);
 * `partner`: the hand-over team's shared + member addresses (Set);
 * `machineEntries`: the workspace's machine-sender entries;
 * `removedByAgent`: people an agent took off the Cc (Set);
 * `unattended`: when the requester is an automation's mailbox, its address.
 */
export function filterConversationParticipants(candidates, {
  own = [], agents = new Set(), partner = new Set(), machineEntries = [], removedByAgent = new Set(),
  unattended = null, entryMatches = null, max = MAX_PARTICIPANTS,
} = {}) {
  const leftOff = {
    ownMailbox: 0, agent: 0, partnerTeam: 0, automated: 0, removedByAgent: 0, unattended: 0, overLimit: 0,
  };
  const list = [];
  const seen = new Set();
  const skipUnattended = bareAddress(unattended);
  for (const raw of listOf(candidates)) {
    const address = bareAddress(raw);
    if (!address || seen.has(address)) continue;
    seen.add(address);
    if (isOwnAddress(address, own)) { leftOff.ownMailbox += 1; continue; }
    if (agents.has(address)) { leftOff.agent += 1; continue; }
    if (partner.has(address)) { leftOff.partnerTeam += 1; continue; }
    if (AUTOMATED_ADDRESS.test(address)
      || (typeof entryMatches === 'function' && listOf(machineEntries).some((entry) => entryMatches(entry, address)))) {
      leftOff.automated += 1;
      continue;
    }
    if (skipUnattended && address === skipUnattended) { leftOff.unattended += 1; continue; }
    if (removedByAgent.has(address)) { leftOff.removedByAgent += 1; continue; }
    if (list.length >= max) { leftOff.overLimit += 1; continue; }
    list.push(address);
  }
  return { list, leftOff };
}

const nobody = (unavailable) => ({ list: [], leftOff: {}, unavailable });

/**
 * Everyone on the conversation of this event's ticket, cleaned (see the
 * header). Returns { list, leftOff, unavailable? }. Never throws.
 */
export async function resolveConversationParticipants(context, { workspaceId = null } = {}) {
  try {
    const ticket = context?.ticket || {};
    const ticketId = Number(ticket.id);
    if (!Number.isInteger(ticketId) || ticketId <= 0) return { list: [], leftOff: {} };
    // The editor's Preview runs on a sample ticket: never read a real thread for it.
    if (context?.event?.source === 'preview') return { list: [], leftOff: {}, preview: true };
    const wsId = Number(workspaceId ?? context?.workspace?.id ?? ticket.workspaceId);

    let own;
    try {
      own = await ownMailboxAddresses({ staleOk: true });
    } catch (err) {
      logger.warn(`Conversation participants: our mailboxes not read, nobody is reached this time: ${err.message}`);
      return nobody('mailboxes');
    }

    // The ticket row as stored (the event context's copy may lack To/reply Cc).
    const row = await Promise.resolve()
      .then(() => prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true, workspaceId: true, toEmails: true, ccEmails: true, replyCcEmails: true, handedOverTo: true,
          requester: { select: { email: true, unattended: true } },
        },
      }))
      .catch(() => null);
    const source = {
      ...ticket,
      ...(row || {}),
      requester: row?.requester || ticket.requester || (context?.requester?.email ? { email: context.requester.email } : null),
    };
    const entries = await Promise.resolve()
      .then(() => prisma.ticketThreadEntry.findMany({
        where: { ticketId, isPrivate: false },
        select: {
          id: true, actorEmail: true, rawPayload: true, isPrivate: true, visibility: true, occurredAt: true,
        },
        orderBy: { occurredAt: 'asc' },
        take: ENTRY_ROWS,
      }))
      .catch((err) => {
        logger.warn(`Conversation participants: thread entries not read for ticket ${ticketId} (the ticket's own lists only): ${err.message}`);
        return [];
      });
    const candidates = conversationCandidates(source, entries);
    if (!candidates.length) return { list: [], leftOff: {} };

    let agents;
    try {
      const techs = Number.isInteger(wsId) && wsId > 0
        ? await prisma.technician.findMany({
          // ACTIVE technicians only (review, 6 Dec 2026): an inactive imported
          // technician row can be a senior person outside the service desk who
          // must get the notice — they count as an ordinary person.
          where: { workspaceId: wsId, isActive: true, email: { in: candidates, mode: 'insensitive' } },
          select: { email: true },
        })
        : [];
      agents = new Set(listOf(techs).map((t) => bareAddress(t.email)).filter(Boolean));
    } catch (err) {
      logger.warn(`Conversation participants: technician check failed, nobody is reached this time: ${err.message}`);
      return nobody('agents');
    }

    let removedByAgent;
    try {
      const [replies, ccChanges] = await Promise.all([
        prisma.ticketThreadEntry.findMany({
          where: { ticketId, source: 'ticketpulse_user', eventType: 'reply', isPrivate: false },
          select: { occurredAt: true, rawPayload: true },
          orderBy: { occurredAt: 'desc' },
          take: HISTORY_ROWS,
        }),
        prisma.ticketActivity.findMany({
          where: { ticketId, activityType: 'cc_changed' },
          select: { performedAt: true, details: true },
          orderBy: { performedAt: 'desc' },
          take: HISTORY_ROWS,
        }),
      ]);
      removedByAgent = agentRemovedFromHistory(replies, ccChanges);
    } catch (err) {
      logger.warn(`Conversation participants: "taken off the Cc" history not read, nobody is reached this time: ${err.message}`);
      return nobody('cc_history');
    }

    // The hand-over team's own addresses, on a ticket handed over to it. A
    // failed read fails CLOSED (nobody this time): the team must never get
    // IT's notice. A ticket not handed over, or no team rows, is no error.
    // The ticket's own requester is never taken off as a member.
    const partner = new Set();
    if (String(source.handedOverTo || '').trim()) {
      let team;
      try {
        const { default: teamForwardService } = await import('./teamForwardService.js');
        team = await teamForwardService.handoverTeamForTicket(wsId, source, { strict: true });
      } catch (err) {
        logger.warn(`Conversation participants: the hand-over team could not be read, nobody is reached this time: ${err.message}`);
        return nobody('partner');
      }
      const requesterAddress = bareAddress(source.requester?.email);
      if (team) {
        const shared = bareAddress(team.email);
        if (shared) partner.add(shared);
        listOf(team.memberEmails).map(bareAddress).filter((a) => a && a !== requesterAddress).forEach((a) => partner.add(a));
      }
    }

    let machineEntries = [];
    let entryMatches = null;
    try {
      const machine = await import('./machineSenderService.js');
      entryMatches = machine.entryMatches;
      const { entries: saved } = await machine.getMachineSenders(wsId);
      machineEntries = [...new Set([...listOf(machine.DEFAULT_ENTRIES), ...listOf(saved).map((e) => e?.value).filter(Boolean)])];
    } catch {
      machineEntries = [];
    }

    return filterConversationParticipants(candidates, {
      own,
      agents,
      partner,
      machineEntries,
      entryMatches,
      removedByAgent,
      unattended: source.requester?.unattended === true ? source.requester.email : null,
    });
  } catch (err) {
    logger.warn(`Conversation participants not resolved (nobody this time): ${err.message}`);
    return nobody('error');
  }
}

export default {
  conversationCandidates, filterConversationParticipants, resolveConversationParticipants, MAX_PARTICIPANTS,
};
