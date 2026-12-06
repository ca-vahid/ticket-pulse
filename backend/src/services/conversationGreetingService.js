/**
 * {{ conversation.greetingNames }} (DS hand-over relay, Dec 2026): "Hi Alice
 * and Priya," — a greeting that names everyone who WROTE on the ticket's
 * e-mail conversation, for notices like "Handed over to another team".
 *
 * Who is named, in this order:
 *   1. the ticket's requester, when they have a usable first name;
 *   2. every other distinct sender of a public conversation message (the
 *      hand-over forward's rule: handOverForward.isPublicConversationMessage),
 *      in the order they first wrote.
 * People only on To/Cc who never wrote are not named (they still get the
 * notice through `conversation_participants`).
 *
 * Never named: the workspace's ACTIVE technicians, our own mailboxes
 * and their aliases / +tags, automated senders (no-reply, mailer-daemon …),
 * Ticket Pulse's own system entries, every partner team's shared address, and
 * the members of the team the ticket is handed over to (unless that member is
 * the requester). A failed team read gives the requester's greeting name.
 *
 * First names: the requester row for that address (one batched lookup), else
 * the entry's sender name, through requesterGreetingName — so a shared
 * mailbox ("Accounts Payable", "IT Help Desk", an address) is skipped rather
 * than greeted as "Hi Accounts,". Only letters, apostrophes, hyphens and dots
 * are accepted in a first name (it is plain text in an HTML e-mail). The same
 * person twice (case, a +tag, the same full name from two addresses) counts
 * once; two different people with one first name get their last initial
 * ("David S. and David M.").
 *
 * Wording: 1 → "Alice"; 2 → "Alice and Priya"; 3–4 → "Alice, Priya and Bob";
 * 5 or more → "everyone". Nobody usable → the requester's greeting name, or
 * "there". So `Hi {{ conversation.greetingNames }},` always reads right.
 *
 * Cheap and lazy: the engine computes it only for a workflow that uses the
 * variable — one thread read (no bodies), one requester lookup, one
 * technician lookup. A preview (event.source 'preview') never reads a thread.
 * Never throws.
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { requesterGreetingName } from './requesterProfileService.js';
import { isPublicConversationMessage } from './handOverForward.js';
import { bareAddress, isOwnAddress, ownMailboxAddresses } from './originalRecipientsService.js';
import { AUTOMATED_ADDRESS } from './conversationParticipantsService.js';

export const MAX_NAMED = 4;
const ENTRY_ROWS = 1000;
const NAME_OK = /^[\p{L}\p{M}][\p{L}\p{M}'’.-]*$/u;

const listOf = (v) => (Array.isArray(v) ? v : []);
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
/** a+tag@x → a@x, lowercase (the same mailbox). */
const baseAddress = (address) => {
  const bare = bareAddress(address);
  return bare ? bare.replace(/^([^@+]+)\+[^@]*@/, '$1@') : '';
};

/** "Alice" / "Alice and Priya" / "Alice, Priya and Bob" / "everyone"; `fallback` for none. */
export function formatGreetingNames(names, fallback = 'there') {
  const list = listOf(names).map(clean).filter(Boolean);
  if (list.length === 0) return clean(fallback) || 'there';
  if (list.length > MAX_NAMED) return 'everyone';
  if (list.length === 1) return list[0];
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** A usable first name for { name, email }, or null ("there", markup, a mailbox). */
export function usableFirstName(person) {
  const first = requesterGreetingName({ name: person?.name, email: person?.email });
  if (!first || first === 'there') return null;
  return NAME_OK.test(first) ? first : null;
}

/** The last name's initial ("S" for "David Smith" or "Smith, David"), or ''. */
function lastInitial(name) {
  const raw = clean(String(name || '').replace(/\([^)]*\)/g, ' '));
  if (!raw || raw.includes('@')) return '';
  const last = raw.includes(',') ? raw.split(',')[0].trim() : raw.split(/\s+/).slice(1).pop() || '';
  const letter = (last.match(/\p{L}/u) || [''])[0];
  return letter ? letter.toUpperCase() : '';
}

/**
 * The pure part. `people`: [{ email, name, at }] (the requester first,
 * flagged `requester: true`), `exclude(address, person)`: true to leave out. Returns
 * the names to greet, in order.
 */
export function greetingNamesFor(people, { exclude = () => false } = {}) {
  const seenAddress = new Set();
  const seenFullName = new Set();
  const chosen = [];
  for (const person of listOf(people)) {
    const address = baseAddress(person?.email);
    if (address) {
      if (seenAddress.has(address)) continue;
      if (exclude(address, person)) { seenAddress.add(address); continue; }
    } else if (!person?.requester) {
      continue; // a sender we cannot identify
    }
    const first = usableFirstName(person);
    const fullName = clean(person?.name).toLowerCase();
    if (address) seenAddress.add(address);
    if (!first) continue;
    // The same person from a second address (same full name): once.
    if (fullName && fullName.includes(' ') && seenFullName.has(fullName)) continue;
    if (fullName) seenFullName.add(fullName);
    chosen.push({ first, name: person?.name || '', address });
  }
  // Two different people with one first name: add their last initial.
  const counts = new Map();
  for (const c of chosen) counts.set(c.first.toLowerCase(), (counts.get(c.first.toLowerCase()) || 0) + 1);
  return chosen.map((c) => {
    if (counts.get(c.first.toLowerCase()) < 2) return c.first;
    const initial = lastInitial(c.name);
    return initial ? `${c.first} ${initial}.` : c.first;
  });
}

function fallbackName(context) {
  const requester = context?.requester || null;
  const given = clean(requester?.greetingName);
  const name = given || (requester ? requesterGreetingName(requester) : 'there');
  return name && (name === 'there' || NAME_OK.test(name)) ? name : 'there';
}

/**
 * The greeting names for this event's ticket. Returns a string; never throws.
 */
export async function resolveConversationGreetingNames(context, { workspaceId = null } = {}) {
  const fallback = fallbackName(context);
  try {
    const ticketId = Number(context?.ticket?.id);
    if (context?.event?.source === 'preview' || !Number.isInteger(ticketId) || ticketId <= 0) return fallback;
    const wsId = Number(workspaceId ?? context?.workspace?.id ?? context?.ticket?.workspaceId);

    // One thread read, no bodies (the senders and the message rule's fields).
    const entries = await prisma.ticketThreadEntry.findMany({
      where: { ticketId, isPrivate: false },
      select: {
        id: true, actorEmail: true, actorName: true, authorType: true, source: true, eventType: true,
        isPrivate: true, visibility: true, occurredAt: true, rawPayload: true,
      },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      take: ENTRY_ROWS,
    });
    // The rule wants a body; the senders are what matters here.
    const writers = listOf(entries)
      .filter((e) => isPublicConversationMessage({ ...e, bodyText: e.bodyText || 'message' }))
      .filter((e) => bareAddress(e.actorEmail));

    const requester = context?.requester || {};
    const requesterEmail = bareAddress(requester.email || context?.ticket?.requester?.email);
    const addresses = [...new Set([requesterEmail, ...writers.map((e) => bareAddress(e.actorEmail))].filter(Boolean))];

    const [rows, techs, own, partner] = await Promise.all([
      addresses.length
        ? prisma.requester.findMany({ where: { email: { in: addresses, mode: 'insensitive' } }, select: { email: true, name: true } })
          .catch(() => [])
        : [],
      addresses.length && Number.isInteger(wsId) && wsId > 0
        // ACTIVE technicians only: an inactive technician row is an ordinary person.
        ? prisma.technician.findMany({ where: { workspaceId: wsId, isActive: true, email: { in: addresses, mode: 'insensitive' } }, select: { email: true } })
        : [],
      ownMailboxAddresses({ staleOk: true }).catch(() => []),
      partnerAddresses(wsId, context?.ticket),
    ]);
    const names = new Map(listOf(rows).map((r) => [bareAddress(r.email), clean(r.name)]).filter(([a, n]) => a && n));
    const agents = new Set(listOf(techs).map((t) => baseAddress(t.email)).filter(Boolean));

    const people = [];
    if (requesterEmail || requester.name) {
      people.push({ requester: true, email: requesterEmail, name: names.get(requesterEmail) || requester.name || '' });
    }
    for (const e of writers) {
      const email = bareAddress(e.actorEmail);
      people.push({ email, name: names.get(email) || e.actorName || '', at: e.occurredAt });
    }
    // The requester is greeted even when they are one of our agents, or a member
    // of the team the ticket went to (their own request).
    const exclude = (address, person) => (!person?.requester && agents.has(address))
      || partner.shared.has(address)
      || (!person?.requester && partner.members.has(address))
      || isOwnAddress(address, own)
      || AUTOMATED_ADDRESS.test(address);
    const greeted = greetingNamesFor(people, { exclude });
    return formatGreetingNames(greeted, fallback);
  } catch (err) {
    logger.warn(`Conversation greeting names not worked out for ticket ${context?.ticket?.id} (the requester's greeting name instead): ${err.message}`);
    return fallback;
  }
}

/**
 * Every partner team's shared address, and the members of the team this ticket
 * went to. A failed read throws (the caller falls back to the requester's
 * greeting name: fail closed, a team member is never greeted by mistake); no
 * team rows at all is simply empty.
 */
async function partnerAddresses(workspaceId, ticket) {
  const shared = new Set();
  const members = new Set();
  const { default: teamForwardService, handedOverToTeam } = await import('./teamForwardService.js');
  for (const team of await teamForwardService.partnerTeams(workspaceId, { strict: true })) {
    const address = baseAddress(team.email);
    if (address) shared.add(address);
    if (handedOverToTeam(ticket, team)) for (const m of listOf(team.memberEmails)) { const a = baseAddress(m); if (a) members.add(a); }
  }
  return { shared, members };
}

/**
 * Engine hook: put conversation.greetingNames on the context when the
 * workflow uses it and it is not there yet. Returns the (new) context.
 */
export async function enrichEventContextWithGreetingNames(eventContext, { uses = true, workspaceId = null } = {}) {
  if (!uses || !eventContext || typeof eventContext !== 'object') return eventContext;
  if (typeof eventContext.conversation?.greetingNames === 'string' && eventContext.conversation.greetingNames) return eventContext;
  const greetingNames = await resolveConversationGreetingNames(eventContext, { workspaceId });
  return { ...eventContext, conversation: { ...(eventContext.conversation || {}), greetingNames } };
}

export default {
  formatGreetingNames, greetingNamesFor, usableFirstName, resolveConversationGreetingNames, enrichEventContextWithGreetingNames,
};
