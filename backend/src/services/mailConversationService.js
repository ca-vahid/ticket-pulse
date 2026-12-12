import { Prisma } from '@prisma/client';
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { normalizeMessageId } from './emailThreadingService.js';
import { isDistinctiveSubject, normalizeThreadSubject } from '../utils/threadSubject.js';

/**
 * Mail conversations (mail thread gaps, Dec 2026).
 *
 * A ticket started by copying the IT mailbox on an outside conversation lost
 * four messages to the hold queue: an agent's reply-all from Outlook on the
 * web carried no In-Reply-To / References and no [TP-n] tag, and the three
 * replies after it referenced only that held mail. Every one of them carried
 * the same Outlook conversation id (Graph `conversationId`) as the ticket's
 * own mail, which Ticket Pulse never kept.
 *
 * This module:
 *  - stamps every thread entry ingested from a mailbox with
 *    rawPayload.mailThread = { connectionId, conversationId } (no migration:
 *    a new column would break every thread-entry read until the migration is
 *    applied by hand, and the lookup below is bounded by time and workspace);
 *  - finds the tickets a conversation already lives on (thread entries, and
 *    held mail a person or a rule filed on a ticket);
 *  - judges who took part (a conversation id alone never files a mail: one
 *    sender, recipient or Cc must be someone on the ticket, because Exchange
 *    can group unrelated mail with one subject into one conversation);
 *  - ranks candidate tickets for mail that still has to wait (subject with
 *    reply prefixes and outside-mail tags peeled off, people in common, recency).
 */

export const CONVERSATION_LOOKBACK_DAYS = 120;
export const CANDIDATE_LOOKBACK_DAYS = 60;
export const MAX_CANDIDATES = 5;
const DAY = 24 * 60 * 60 * 1000;
const GONE = ['Deleted', 'Spam'];
const EMAIL_SHAPE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const SYSTEM_DOMAIN = /@ticketpulse\.internal$/i;

/** Who files mail into a ticket on the conversation's word. */
export const CONVERSATION_ACTOR = Object.freeze({ email: 'auto:same_conversation', name: 'Ticket Pulse (same conversation)', role: 'system', technicianId: null });

const lc = (v) => String(v || '').trim().toLowerCase();

/** The Graph conversation id of a mail, or null. */
export function conversationIdOf(email) {
  const v = String(email?.conversationId || '').trim();
  return v && v.length <= 1024 ? v : null;
}

/** rawPayload.mailThread for a thread entry made from this mail, or null when the mail has no conversation id. */
export function mailThreadStamp(connection, email) {
  const conversationId = conversationIdOf(email);
  const connectionId = Number(connection?.id);
  if (!conversationId || !Number.isInteger(connectionId) || connectionId <= 0) return null;
  return { connectionId, conversationId };
}

/** `{ mailThread }` to spread into a rawPayload, or {}. */
export function mailThreadPayload(connection, email) {
  const stamp = mailThreadStamp(connection, email);
  return stamp ? { mailThread: stamp } : {};
}

function addressesOf(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[,;]/);
  const out = [];
  for (const item of list) {
    const s = String(item || '').trim();
    const angle = s.match(/<([^<>]+)>/);
    const a = lc(angle ? angle[1] : s);
    if (EMAIL_SHAPE.test(a)) out.push(a);
  }
  return out;
}

/** Everyone on a mail: sender, the person it was sent on behalf of, To and Cc. */
export function mailParticipants(email) {
  return new Set([
    ...addressesOf([email?.from, email?.sender, email?.onBehalfOf?.email]),
    ...addressesOf(email?.to),
    ...addressesOf(email?.cc),
  ]);
}

/** Message-ids this mail answers (In-Reply-To first, then References), in the canonical <...> form. */
export function referenceIdsOf(email) {
  const raw = `${email?.inReplyTo || ''} ${email?.references || ''}`;
  return [...new Set([...raw.matchAll(/<[^<>\s]+>/g)].map((m) => normalizeMessageId(m[0])).filter(Boolean))];
}

/** The addresses in `mail` that are also people on the ticket, ours (`exclude`) left out. */
export function sharedParticipants(mail, ticketPeople, exclude = []) {
  const own = new Set((exclude || []).map(lc));
  const isOwn = (a) => own.has(a) || [...own].some((o) => {
    const [local, domain] = o.split('@');
    return Boolean(local && domain) && a.startsWith(`${local}+`) && a.endsWith(`@${domain}`);
  });
  const people = ticketPeople instanceof Set ? ticketPeople : new Set(ticketPeople || []);
  return [...(mail instanceof Set ? mail : new Set(mail || []))].filter((a) => people.has(a) && !isOwn(a) && !SYSTEM_DOMAIN.test(a));
}

/**
 * People on the mail who are neither ours (mailboxes) nor active agents of the
 * workspace. A conversation link files an agent's mail as a PUBLIC reply, so it
 * needs someone outside the team on it: an agents-only discussion that happens
 * to share the Outlook conversation stays held for a person. Never throws (a
 * failed agent lookup counts everyone as an agent: nobody outside).
 */
export async function outsidePeople(workspaceId, email, own = []) {
  const people = mailParticipants(email);
  // Everyone on the mail minus our own mailboxes (and their +tags) and system addresses.
  const candidates = sharedParticipants(people, people, own);
  if (!candidates.length) return [];
  try {
    const rows = await prisma.technician.findMany({
      where: { workspaceId: Number(workspaceId), isActive: true, email: { in: candidates, mode: 'insensitive' } },
      select: { email: true },
    });
    const agents = new Set((Array.isArray(rows) ? rows : []).map((r) => lc(r.email)));
    return candidates.filter((a) => !agents.has(a));
  } catch (err) {
    logger.warn(`mailConversation: agent lookup failed (counting nobody as outside): ${err.message}`);
    return [];
  }
}

/**
 * People on each ticket: its requester, its "Also for" (Cc) and To lists, and
 * everyone who wrote on its thread (plus the senders of held mail filed on it).
 * Returns Map ticketId → Set. Never throws.
 */
export async function ticketParticipants(workspaceId, ticketIds) {
  const ids = [...new Set((ticketIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 25);
  const out = new Map(ids.map((id) => [id, new Set()]));
  if (!ids.length) return out;
  const soft = (fn) => Promise.resolve().then(fn).then((r) => (Array.isArray(r) ? r : [])).catch((err) => {
    logger.debug?.(`mailConversation: participant read failed (${err.message})`);
    return [];
  });
  const [tickets, entries, held] = await Promise.all([
    soft(() => prisma.ticket.findMany({
      where: { id: { in: ids }, workspaceId: Number(workspaceId) },
      select: { id: true, ccEmails: true, toEmails: true, requester: { select: { email: true } } },
    })),
    soft(() => prisma.ticketThreadEntry.findMany({
      where: { ticketId: { in: ids }, actorEmail: { not: null } },
      select: { ticketId: true, actorEmail: true },
      distinct: ['ticketId', 'actorEmail'],
      take: 2000,
    })),
    soft(() => prisma.mailboxHeldMessage.findMany({
      where: { workspaceId: Number(workspaceId), resolvedTicketId: { in: ids }, status: { in: ['attached', 'created'] } },
      select: { resolvedTicketId: true, fromEmail: true },
      take: 500,
    })),
  ]);
  const add = (id, list) => {
    const set = out.get(Number(id));
    if (!set) return;
    for (const a of addressesOf(list)) set.add(a);
  };
  for (const t of tickets) add(t.id, [t.requester?.email, ...(Array.isArray(t.ccEmails) ? t.ccEmails : []), ...(Array.isArray(t.toEmails) ? t.toEmails : [])]);
  for (const e of entries) add(e.ticketId, [e.actorEmail]);
  for (const h of held) add(h.resolvedTicketId, [h.fromEmail]);
  return out;
}

/**
 * People on each ticket who are outside the team: its requester and the
 * addresses on its "Also for" (Cc) and To lists, minus active agents of the
 * workspace and our own mailboxes. Thread authors do NOT count here (review,
 * 12 Dec 2026): an agent who forwarded the thread to a stranger must not make
 * the stranger's reply look like the ticket's conversation. Returns Map
 * ticketId → Set. Never throws (a failed agent lookup leaves only the requester).
 */
export async function ticketCustomers(workspaceId, ticketIds, own = []) {
  const ids = [...new Set((ticketIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 25);
  const out = new Map(ids.map((id) => [id, new Set()]));
  if (!ids.length) return out;
  const tickets = await Promise.resolve().then(() => prisma.ticket.findMany({
    where: { id: { in: ids }, workspaceId: Number(workspaceId) },
    select: { id: true, ccEmails: true, toEmails: true, requester: { select: { email: true } } },
  })).then((r) => (Array.isArray(r) ? r : [])).catch(() => []);
  const lists = new Map(tickets.map((t) => [t.id, {
    requester: addressesOf([t.requester?.email]),
    others: addressesOf([...(Array.isArray(t.ccEmails) ? t.ccEmails : []), ...(Array.isArray(t.toEmails) ? t.toEmails : [])]),
  }]));
  const everyone = [...new Set([...lists.values()].flatMap((l) => [...l.requester, ...l.others]))];
  let agents = null;
  if (everyone.length) {
    agents = await Promise.resolve().then(() => prisma.technician.findMany({
      where: { workspaceId: Number(workspaceId), isActive: true, email: { in: everyone, mode: 'insensitive' } },
      select: { email: true },
    })).then((r) => new Set((Array.isArray(r) ? r : []).map((a) => lc(a.email)))).catch(() => null);
  }
  for (const [id, l] of lists) {
    // The requester is the requester even when they are an agent somewhere; Cc/To only when not an agent.
    const keep = [...l.requester, ...(agents ? l.others.filter((a) => !agents.has(a)) : [])];
    for (const a of sharedParticipants(new Set(keep), new Set(keep), own)) out.get(id)?.add(a);
  }
  return out;
}

/**
 * Raw SQL for the conversation lookups (review I8, 12 Dec 2026). Prisma's JSON
 * `path`/`equals` compiles to `#>`, which no expression index serves; these use
 * exactly the expressions the indexes in migrations
 * 20261212120000_thread_entry_mail_conversation_idx and
 * 20261212120100_held_message_conversation_idx are built on. Pure: they return
 * a Prisma.Sql (`.sql` + `.values`) the controller can EXPLAIN in production.
 */
/** The Postgres text of a Prisma.Sql ($1, $2, … placeholders), for EXPLAIN and tests. Pure. */
export function sqlText(query) {
  if (typeof query?.text === 'string') return query.text;
  const strings = Array.isArray(query?.strings) ? query.strings : [];
  return strings.reduce((acc, s, i) => (i === 0 ? s : `${acc}$${i}${s}`), '');
}

export function conversationEntriesSql({ workspaceId, connectionId, conversationId, since }) {
  return Prisma.sql`
    SELECT ticket_id AS "ticketId", MAX(occurred_at) AS "lastAt"
    FROM ticket_thread_entries
    WHERE (raw_payload #>> '{mailThread,conversationId}') = ${String(conversationId)}
      AND (raw_payload #>> '{mailThread,connectionId}') = ${String(Number(connectionId))}
      AND workspace_id = ${Number(workspaceId)}
      AND source = 'email_inbound'
      AND occurred_at >= ${since}
    GROUP BY ticket_id
    ORDER BY 2 DESC
    LIMIT 50`;
}

export function conversationHeldSql({ workspaceId, connectionId, conversationId, since, statuses = ['attached', 'created'] }) {
  return Prisma.sql`
    SELECT id, resolved_ticket_id AS "resolvedTicketId", received_at AS "receivedAt", resolved_at AS "resolvedAt", status
    FROM mailbox_held_messages
    WHERE (email_payload->>'conversationId') = ${String(conversationId)}
      AND workspace_id = ${Number(workspaceId)}
      AND connection_id = ${Number(connectionId)}
      AND received_at >= ${since}
      AND status IN (${Prisma.join(statuses.map(String))})
    ORDER BY received_at DESC
    LIMIT 50`;
}

/**
 * Tickets a conversation lives on in this workspace and mailbox: thread
 * entries stamped with it and held mail of the conversation a person or a rule
 * filed on a ticket, both within CONVERSATION_LOOKBACK_DAYS. Deleted / spam
 * tickets are left out. Newest first: [{ ticket, lastAt, via }]. Never throws.
 */
export async function ticketsInConversation({ workspaceId, connectionId, conversationId, now = Date.now() }) {
  const cid = String(conversationId || '').trim();
  const ws = Number(workspaceId);
  const conn = Number(connectionId);
  if (!cid || !ws || !conn) return [];
  const since = new Date(now - CONVERSATION_LOOKBACK_DAYS * DAY);
  const soft = (fn) => Promise.resolve().then(fn).then((r) => (Array.isArray(r) ? r : [])).catch((err) => {
    logger.warn(`mailConversation: conversation lookup failed (non-fatal): ${err.message}`);
    return [];
  });
  const [entries, held] = await Promise.all([
    soft(() => prisma.$queryRaw(conversationEntriesSql({ workspaceId: ws, connectionId: conn, conversationId: cid, since }))),
    soft(() => prisma.$queryRaw(conversationHeldSql({ workspaceId: ws, connectionId: conn, conversationId: cid, since }))),
  ]);
  const latest = new Map();
  const note = (ticketId, at, via) => {
    const id = Number(ticketId);
    if (!id) return;
    const t = at ? new Date(at).getTime() : 0;
    const cur = latest.get(id);
    if (!cur || t > cur.t) latest.set(id, { t, via: cur && cur.via !== via ? 'thread_entry+held' : via });
  };
  for (const e of entries) note(e.ticketId, e.lastAt, 'thread_entry');
  for (const h of held) note(h.resolvedTicketId, h.receivedAt || h.resolvedAt, 'held_filed');
  if (!latest.size) return [];
  const tickets = await soft(() => prisma.ticket.findMany({ where: { id: { in: [...latest.keys()] }, workspaceId: ws, status: { notIn: GONE } } }));
  return tickets
    .map((ticket) => ({ ticket, lastAt: new Date(latest.get(ticket.id).t), via: latest.get(ticket.id).via }))
    .sort((a, b) => b.lastAt - a.lastAt);
}

/**
 * Tickets that took a held mail this mail answers: its In-Reply-To /
 * References name a held message a person (or a rule) already filed. Strict
 * references only. Newest first: [{ ticket, heldId }]. Never throws.
 */
export async function ticketsOfFiledParents(workspaceId, email) {
  const refs = referenceIdsOf(email);
  if (!refs.length) return [];
  const bare = refs.map((r) => r.slice(1, -1));
  try {
    const rows = await prisma.mailboxHeldMessage.findMany({
      where: {
        workspaceId: Number(workspaceId),
        internetMessageId: { in: [...refs, ...bare] },
        status: { in: ['attached', 'created'] },
        resolvedTicketId: { not: null },
      },
      select: { id: true, resolvedTicketId: true, resolvedAt: true },
      orderBy: { resolvedAt: 'desc' },
      take: 20,
    });
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) return [];
    const tickets = await prisma.ticket.findMany({
      where: { id: { in: [...new Set(list.map((r) => r.resolvedTicketId))] }, workspaceId: Number(workspaceId), status: { notIn: GONE } },
    });
    const byId = new Map((Array.isArray(tickets) ? tickets : []).map((t) => [t.id, t]));
    const seen = new Set();
    const out = [];
    for (const r of list) {
      const ticket = byId.get(r.resolvedTicketId);
      if (!ticket || seen.has(ticket.id)) continue;
      seen.add(ticket.id);
      out.push({ ticket, heldId: r.id });
    }
    return out;
  } catch (err) {
    logger.warn(`mailConversation: filed-parent lookup failed (non-fatal): ${err.message}`);
    return [];
  }
}

/**
 * Score a ticket for a held mail: the subject must be the same (after peeling),
 * then people in common and recency decide the order. Pure.
 */
export function scoreCandidate({ sameSubject, shared = [], updatedAt = null, now = Date.now() }) {
  if (!sameSubject) return 0;
  const ageDays = updatedAt ? Math.max(0, (now - new Date(updatedAt).getTime()) / DAY) : 30;
  const recency = Math.max(0, 1 - ageDays / 30) * 20;
  return Math.round(50 + Math.min(shared.length, 4) * 10 + recency);
}

function ageWords(updatedAt, now = Date.now()) {
  if (!updatedAt) return null;
  const days = Math.floor(Math.max(0, now - new Date(updatedAt).getTime()) / DAY);
  return days === 0 ? 'updated today' : days === 1 ? 'updated yesterday' : `updated ${days} days ago`;
}

/**
 * Candidate tickets for a mail that is about to be held: same peeled subject
 * (open or closed, touched in the last CANDIDATE_LOOKBACK_DAYS), ranked by
 * people in common and recency. Hints for Mail review and Mail triage only:
 * nothing here ever files a mail on its own. Returns
 * { candidates: [{ ticketId, why, score, shared }], bestGuessTicketId } or null. Never throws.
 */
export async function threadCandidates(workspaceId, email, { own = [], extra = [], now = Date.now() } = {}) {
  try {
    const normalized = normalizeThreadSubject(email?.subject);
    const people = mailParticipants(email);
    const extraIds = [...new Set((extra || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    let rows = [];
    if (isDistinctiveSubject(normalized)) {
      // The longest word run that survives in the raw subject narrows the query; the peeled compare decides.
      const probe = normalized.slice(0, 120);
      rows = await Promise.resolve().then(() => prisma.ticket.findMany({
        where: {
          workspaceId: Number(workspaceId),
          status: { notIn: GONE },
          updatedAt: { gte: new Date(now - CANDIDATE_LOOKBACK_DAYS * DAY) },
          subject: { contains: probe, mode: 'insensitive' },
        },
        select: { id: true, subject: true, updatedAt: true, status: true },
        orderBy: { updatedAt: 'desc' },
        take: 25,
      })).then((r) => (Array.isArray(r) ? r : [])).catch(() => []);
      rows = rows.filter((t) => normalizeThreadSubject(t.subject) === normalized);
    }
    if (extraIds.length) {
      const known = new Set(rows.map((r) => r.id));
      const more = await Promise.resolve().then(() => prisma.ticket.findMany({
        where: { id: { in: extraIds.filter((id) => !known.has(id)) }, workspaceId: Number(workspaceId), status: { notIn: GONE } },
        select: { id: true, subject: true, updatedAt: true, status: true },
      })).then((r) => (Array.isArray(r) ? r : [])).catch(() => []);
      rows = [...rows, ...more.map((t) => ({ ...t, conversation: true }))];
    }
    if (!rows.length) return null;
    const participants = await ticketParticipants(workspaceId, rows.map((r) => r.id));
    const scored = rows.map((t) => {
      const sameSubject = normalizeThreadSubject(t.subject) === normalized && isDistinctiveSubject(normalized);
      const shared = sharedParticipants(people, participants.get(t.id) || new Set(), own);
      // A ticket the conversation id names counts like a same-subject one.
      const score = scoreCandidate({ sameSubject: sameSubject || t.conversation === true, shared, updatedAt: t.updatedAt, now });
      const why = [
        t.conversation ? 'same Outlook conversation' : null,
        sameSubject ? 'same subject' : null,
        shared.length ? `${shared.length} ${shared.length === 1 ? 'person' : 'people'} in common (${shared.slice(0, 3).join(', ')})` : 'nobody in common',
        ageWords(t.updatedAt, now),
      ].filter(Boolean).join('; ');
      return { ticketId: t.id, why, score, shared };
    }).filter((c) => c.score > 0).sort((a, b) => b.score - a.score || b.ticketId - a.ticketId).slice(0, MAX_CANDIDATES);
    if (!scored.length) return null;
    // A best guess needs someone in common, or a single candidate: never a subject alone among several.
    const top = scored[0];
    const bestGuessTicketId = top.shared.length || scored.length === 1 ? top.ticketId : null;
    return { candidates: scored, bestGuessTicketId };
  } catch (err) {
    logger.warn(`mailConversation: candidate search failed for "${email?.subject}" (non-fatal): ${err.message}`);
    return null;
  }
}

export default {
  conversationIdOf, mailThreadStamp, mailThreadPayload, mailParticipants, referenceIdsOf, sharedParticipants,
  ticketParticipants, ticketCustomers, ticketsInConversation, ticketsOfFiledParents, threadCandidates, scoreCandidate, outsidePeople,
  conversationEntriesSql, conversationHeldSql, CONVERSATION_ACTOR,
};
