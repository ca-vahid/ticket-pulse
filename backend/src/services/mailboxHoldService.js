import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { decodeEntities } from '../utils/htmlText.js';
import { ValidationError } from '../utils/errors.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import settingsRepository from './settingsRepository.js';
import {
  GROUP_MIN_ROWS, KIND_TICKET_LOOKBACK_HOURS, alertKindKey, groupHeldRows, isAttentionKind, kindLabel, kindTicketFor,
} from '../utils/heldAlertGroups.js';
import { noteAtCount } from './ticketGrouping/rules.js';
import { normalizeMessageId } from './emailThreadingService.js';
import {
  CONVERSATION_ACTOR, CONVERSATION_LOOKBACK_DAYS, conversationIdOf, mailParticipants, outsidePeople, referenceIdsOf, sharedParticipants,
  ticketCustomers, ticketsInConversation,
} from './mailConversationService.js';
import { isDistinctiveSubject, normalizeThreadSubject } from '../utils/threadSubject.js';

/**
 * Cascade release (mail thread gaps, Dec 2026). When a held mail is added to a
 * ticket (or becomes one), the held mail that answers it follows: its
 * In-Reply-To / References name the filed mail (a "reference" link), or it is
 * in the same Outlook conversation in the same mailbox and someone on it is on
 * the ticket (a "conversation" link). Never for these reasons, which are not
 * replies a person wrote into the conversation:
 */
export const NEVER_CASCADE_REASONS = Object.freeze(['sender_burst', 'meeting_invite', 'junk_folder', 'own_mailbox_requester', 'ingest_error']);
// A conversation link (no reference) releases only mail that was held as a reply.
export const CONVERSATION_CASCADE_REASONS = Object.freeze(['unknown_reference', 'ambiguous_sender', 'agent_reply_no_requester']);
export const CASCADE_MAX = 50;
// An "Add to ticket" claim ('attaching') older than this never finished (a crash): it goes back.
export const CLAIM_STALE_MS = 10 * 60 * 1000;
const CLAIM_TAG = 'attaching:';
// The queue as people see it: held mail, and mail being filed right now (shown as "being filed").
export const QUEUE_STATUSES = Object.freeze(['held', 'attaching']);
const CASCADE_ROUNDS = 10;
const BACKFILL_GRAPH_LOOKUPS = 40;

/** Per-user preference: 'off' leaves that person out of this workspace's morning digest (QA 11-12 #1). */
export const HELD_DIGEST_PREF_KEY = 'mail.heldDigest';

/**
 * Mailbox hold queue (MEGA 09-01 Phase RL, RL-4).
 *
 * Inbound mail the ingest decision table (mailboxIngestService) cannot safely
 * thread OR create from is parked here for a human: a reply whose
 * In-Reply-To/References point at mail Ticket Pulse never sent
 * (`unknown_reference`), an agent's reply with no identifiable external
 * requester (`agent_reply_no_requester`), a sender the ladder could not
 * attribute (`ambiguous_sender`), or any unmatched mail on a mailbox whose
 * policy is `replies_only` (`policy_replies_only`).
 *
 * Lifecycle: held → attached | created | discarded. Attach re-runs the
 * ordinary reply ingest (the row IS a reply, so `ticket.reply_received`
 * fires and `ticket.created` never does); Create runs the ordinary
 * new-ticket path with an optional forced requester (the address chooser
 * for `agent_reply_no_requester`). The mapped Graph email is stored on the
 * row (emailPayload + bodyHtml) so both re-hydrate the exact object the
 * ingest pipeline saw.
 *
 * Contract (the ingest service codes against these signatures):
 *   holdMessage(connection, email, { reason, bestGuessTicketId?, candidates?, decision? }) → { id }
 *   isKnownMessageId(workspaceId, ids[]) → boolean
 *   list(workspaceId, { status }) → rows
 *   attach(id, ticketId, actor) → { held, entry }
 *   createTicket(id, { requesterEmail?, actor }) → { held, ticket }
 *   discard(id, actor) → held
 */

export const HOLD_REASONS = Object.freeze([
  'unknown_reference',
  'agent_reply_no_requester',
  'ambiguous_sender',
  'policy_replies_only',
  'ambiguous_ticket', // two or more FreshService tickets match the sender + subject (23 Sep 2026)
  'sender_burst', // helpdesk mailbox: more new mail from one sender in a cycle than the cap; never dropped
  'ingest_error', // helpdesk mailbox: creating the ticket or the reply failed; a person decides, nothing is lost
  'meeting_invite', // QA 11-09 #8: a plain meeting invite or response; not a ticket unless a person makes it one
  'junk_folder', // 4.4.41: Outlook put it in Junk; the nightly check brings it here so a person decides
  // 11 Nov 2026: it would have become a new ticket, but a ticket about the same matter exists
  // (same subject, or a shared invoice / PO number), open or closed. candidates = [{ ticketId, why }].
  'possible_follow_up',
  // 24 Nov 2026 (mail-loop guard): a new ticket would have been filed for one of our own
  // mailboxes (a hand-off from one team mailbox to another). A person files it for the right person.
  'own_mailbox_requester',
]);

/** Short labels for the review screens. */
export const HOLD_REASON_LABELS = Object.freeze({
  unknown_reference: 'Reply to a conversation with no ticket here',
  agent_reply_no_requester: 'A team member\u2019s own e-mail, requester unclear',
  ambiguous_sender: 'Sender unclear',
  policy_replies_only: 'Mailbox takes replies only',
  ambiguous_ticket: 'More than one ticket matches',
  sender_burst: 'Many look-alike e-mails at once',
  ingest_error: 'Could not be filed',
  meeting_invite: 'Meeting invite',
  junk_folder: 'Found in Junk',
  possible_follow_up: 'Looks like a follow-up to an existing ticket',
  own_mailbox_requester: 'From one of our own team mailboxes',
});

export const HOLD_STATUSES = Object.freeze(['held', 'attached', 'created', 'discarded']);
// Mail review can add a held mail, or a skipped one (28 Nov 2026), to a ticket.
export const ATTACHABLE_STATUSES = Object.freeze(['held', 'skipped']);

export const NEW_TICKET_POLICIES = Object.freeze(['create', 'replies_only', 'hold_unmatched']);

/**
 * Repeat alerts in a burst (QA 10-26 #3), per workspace:
 *   off     every extra mail is held on its own (the behaviour before)
 *   shadow  still held, but the row says which ticket it would have joined (default)
 *   on      a mail whose alert kind already has a ticket from the same device in
 *           the last 24 hours is counted on that ticket instead of held. A new
 *           kind, and a broken-sounding kind whose ticket is closed, stay held.
 */
export const BURST_FOLD_MODES = Object.freeze(['off', 'shadow', 'on']);
export const DEFAULT_BURST_FOLD_MODE = 'shadow';
export const burstFoldKey = (workspaceId) => `mailbox_burst_fold_ws${Number(workspaceId)}`;
const BULK_MAX = 500;
const GROUP_TICKET_LOOKBACK_HOURS = 7 * 24;

const SNIPPET_MAX = 500;
const SYSTEM_ACTOR = { email: 'mailbox@ticketpulse.internal', name: 'Ticket Pulse Mail', role: 'system', technicianId: null };
const FOLD_ACTOR = { email: 'mailbox@ticketpulse.internal', name: 'Ticket Pulse burst grouping', role: 'system', technicianId: null };

function normalizeAddressList(list) {
  return [...new Set(
    (Array.isArray(list) ? list : [])
      .map((s) => String(s || '').trim().toLowerCase())
      .filter((s) => s.includes('@')),
  )];
}

// Entities decoded once, after the tags go (shared decoder, Dec 2026).
function stripHtml(html) {
  return decodeEntities(String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * What is stored as the row's candidates: ticket candidates ([{ ticketId, why }],
 * possible_follow_up) as given, a list of addresses normalised, any other shape as it is.
 */
function normalizeCandidates(candidates) {
  if (!Array.isArray(candidates)) return candidates ?? null;
  const tickets = candidates.filter((c) => c && typeof c === 'object' && Number.isInteger(Number(c.ticketId)) && Number(c.ticketId) > 0);
  if (tickets.length) return tickets.map((c) => ({ ticketId: Number(c.ticketId), why: String(c.why || '').slice(0, 300) }));
  return normalizeAddressList(candidates);
}

/** ≤500-char preview for the review card. */
export function snippetFor(email) {
  // A text part or preview can carry codes like &quot; too: decoded once (Dec 2026).
  const plain = email?.bodyPreview || email?.bodyText;
  const raw = (plain ? decodeEntities(plain) : stripHtml(email?.bodyHtml)) || '';
  return String(raw).replace(/\s+/g, ' ').trim().slice(0, SNIPPET_MAX) || null;
}

/** Stable per-connection key even when Graph hands us no RFC Message-ID. */
export function heldMessageKey(email) {
  const mid = String(email?.internetMessageId || '').trim();
  if (mid) return mid.slice(0, 255);
  return `graph:${String(email?.id || '').trim() || 'unknown'}`.slice(0, 255);
}

function actorLabel(actor) {
  return String(actor?.email || actor?.name || 'system').slice(0, 255);
}

/**
 * The email object stored on the row: everything the ingest pipeline reads
 * (graphMailClient.mapGraphMessageForIngest shape) minus the HTML body,
 * which has its own column. Dates are ISO strings in JSON; rehydrate() puts
 * them back.
 */
function serializeEmail(email) {
  if (!email || typeof email !== 'object') return null;
  const rest = { ...email };
  delete rest.bodyHtml; // own column
  const out = {};
  for (const [key, value] of Object.entries(rest)) {
    if (value === undefined || typeof value === 'function') continue;
    out[key] = value instanceof Date ? value.toISOString() : value;
  }
  return out;
}

function rehydrateEmail(row) {
  const payload = row?.emailPayload && typeof row.emailPayload === 'object' ? { ...row.emailPayload } : {};
  const email = {
    id: payload.id || null,
    subject: payload.subject ?? row.subject ?? '',
    from: payload.from ?? row.fromEmail ?? '',
    fromName: payload.fromName ?? row.fromName ?? '',
    to: Array.isArray(payload.to) ? payload.to : (Array.isArray(row.toEmails) ? row.toEmails : []),
    cc: Array.isArray(payload.cc) ? payload.cc : (Array.isArray(row.ccEmails) ? row.ccEmails : []),
    bodyPreview: payload.bodyPreview ?? row.snippet ?? '',
    bodyText: payload.bodyText ?? null,
    conversationId: payload.conversationId ?? null,
    internetMessageId: payload.internetMessageId ?? (row.internetMessageId?.startsWith('graph:') ? null : row.internetMessageId),
    hasAttachments: payload.hasAttachments === true,
    inReplyTo: payload.inReplyTo ?? null,
    references: payload.references ?? null,
    autoSubmitted: payload.autoSubmitted ?? null,
    precedence: payload.precedence ?? null,
    deliveredTo: payload.deliveredTo ?? null,
    xOriginalTo: payload.xOriginalTo ?? null,
    ...payload,
    bodyHtml: row.bodyHtml ?? null,
    receivedAt: payload.receivedAt ? new Date(payload.receivedAt) : (row.receivedAt ? new Date(row.receivedAt) : null),
  };
  return email;
}

function presentHeld(row) {
  if (!row) return row;
  const { connection, bestGuessTicket, resolvedTicket, ...rest } = row;
  const hasBody = Boolean(rest.bodyHtml);
  delete rest.bodyHtml; // never ship the raw body / payload to the list
  delete rest.emailPayload;
  return {
    ...rest,
    hasBody,
    // Being added to a ticket right now (a claim; it finishes or goes back within 10 minutes).
    ...(rest.status === 'attaching' ? { filing: true } : {}),
    connectionAddress: connection?.address || null,
    bestGuessTicket: bestGuessTicket ? {
      id: bestGuessTicket.id,
      displayRef: ticketDisplayRef(bestGuessTicket),
      subject: bestGuessTicket.subject,
      status: bestGuessTicket.status,
    } : null,
    resolvedTicket: resolvedTicket ? {
      id: resolvedTicket.id,
      displayRef: ticketDisplayRef(resolvedTicket),
      subject: resolvedTicket.subject,
    } : null,
  };
}

const TICKET_SUMMARY_SELECT = { id: true, nativeNumber: true, freshserviceTicketId: true, origin: true, subject: true, status: true };

class MailboxHoldService {
  /**
   * A mail the ingest deliberately ignored (loop mail, the mailbox's own mail, "FreshService has it").
   * Until 12 Oct 2026 a skip left only a debug log line, so nobody could see what was ignored or why.
   * Stored beside held mail with status 'skipped': never in the hold queue, never in its digest,
   * and it can still be turned into a ticket from the row. Idempotent; never throws.
   * `decision` (optional): why, e.g. { rule: 'self_send', details: { why, proof } }.
   */
  async recordSkipped(connection, email, reason, { decision = null } = {}) {
    if (!connection?.id || !connection?.workspaceId) return null;
    try {
      const key = heldMessageKey(email);
      const existing = await prisma.mailboxHeldMessage.findFirst({ where: { connectionId: connection.id, internetMessageId: key }, select: { id: true } });
      if (existing) return { id: existing.id, duplicate: true };
      const row = await prisma.mailboxHeldMessage.create({
        data: {
          workspaceId: connection.workspaceId,
          connectionId: connection.id,
          internetMessageId: key,
          fromEmail: String(email?.from || '').trim().toLowerCase().slice(0, 255) || null,
          fromName: String(email?.fromName || '').trim().slice(0, 255) || null,
          toEmails: normalizeAddressList(email?.to),
          ccEmails: normalizeAddressList(email?.cc),
          subject: String(email?.subject || '').trim() || null,
          snippet: snippetFor(email),
          bodyHtml: email?.bodyHtml || null,
          emailPayload: serializeEmail(email),
          receivedAt: email?.receivedAt ? new Date(email.receivedAt) : new Date(),
          reason: String(reason || 'skipped').slice(0, 40),
          ...(decision ? { decision } : {}),
          status: 'skipped',
        },
        select: { id: true },
      });
      return { id: row.id, duplicate: false };
    } catch (err) {
      logger.warn(`mailboxHoldService: skipped mail not recorded (${err.message})`);
      return null;
    }
  }

  /**
   * Park an inbound email. Idempotent on (connectionId, internetMessageId):
   * a second hold for the same mail (poller + webhook, retries) returns the
   * existing row untouched — including its status, so a resolved row is
   * never re-opened by a late duplicate.
   */
  async holdMessage(connection, email, { reason, bestGuessTicketId = null, candidates = null, decision = null } = {}) {
    if (!connection?.id || !connection?.workspaceId) throw new ValidationError('A mailbox connection is required to hold a message');
    const holdReason = HOLD_REASONS.includes(reason) ? reason : 'unknown_reference';
    if (reason && holdReason !== reason) {
      logger.warn(`mailboxHoldService: unknown hold reason "${reason}" stored as unknown_reference`);
    }
    const key = heldMessageKey(email);
    const existing = await prisma.mailboxHeldMessage.findFirst({
      where: { connectionId: connection.id, internetMessageId: key },
      select: { id: true, status: true },
    });
    if (existing) return { id: existing.id, status: existing.status, duplicate: true };

    const to = normalizeAddressList(email?.to);
    const cc = normalizeAddressList(email?.cc);
    const data = {
      workspaceId: connection.workspaceId,
      connectionId: connection.id,
      internetMessageId: key,
      fromEmail: String(email?.from || '').trim().toLowerCase().slice(0, 255) || null,
      fromName: String(email?.fromName || '').trim().slice(0, 255) || null,
      toEmails: to,
      ccEmails: cc,
      subject: String(email?.subject || '').trim() || null,
      snippet: snippetFor(email),
      bodyHtml: email?.bodyHtml || null,
      emailPayload: serializeEmail(email),
      receivedAt: email?.receivedAt ? new Date(email.receivedAt) : new Date(),
      reason: holdReason,
      bestGuessTicketId: Number.isInteger(Number(bestGuessTicketId)) && Number(bestGuessTicketId) > 0 ? Number(bestGuessTicketId) : null,
      candidates: normalizeCandidates(candidates),
      decision: decision ?? null,
      status: 'held',
    };
    try {
      const row = await prisma.mailboxHeldMessage.create({ data, select: { id: true, status: true } });
      logger.info(`Mailbox ingest HELD "${data.subject || '(no subject)'}" from ${data.fromEmail} (${holdReason}) as held #${row.id}`);
      const fold = holdReason === 'sender_burst' ? await this._burstFold(connection, row.id, data) : null;
      return { id: row.id, status: fold?.status || row.status, duplicate: false, ...(fold ? { fold: fold.fold } : {}) };
    } catch (err) {
      // Lost the race against a concurrent hold of the same message.
      if (err?.code === 'P2002') {
        const again = await prisma.mailboxHeldMessage.findFirst({
          where: { connectionId: connection.id, internetMessageId: key },
          select: { id: true, status: true },
        });
        if (again) return { id: again.id, status: again.status, duplicate: true };
      }
      throw err;
    }
  }

  /**
   * Does Ticket Pulse know ANY of these RFC Message-IDs? Checks every place
   * an id we sent or received lives: thread entries (inbound mail + our
   * replies), notification deliveries (workflow/ack mail — RL-5 message_id
   * and the legacy provider_message_id) and the hold queue itself. The
   * ingest decision table uses "every referenced id is unknown" as the
   * agent-initiated-intake signal.
   */
  async isKnownMessageId(workspaceId, ids) {
    const wanted = [...new Set((Array.isArray(ids) ? ids : [ids])
      .map((v) => String(v || '').trim())
      .filter(Boolean))];
    if (!wanted.length || !workspaceId) return false;
    const wsId = Number(workspaceId);
    const [entry, delivery, held] = await Promise.all([
      prisma.ticketThreadEntry.findFirst({
        where: { workspaceId: wsId, emailMessageId: { in: wanted } },
        select: { id: true },
      }),
      prisma.notificationDelivery.findFirst({
        where: {
          workspaceId: wsId,
          OR: [{ messageId: { in: wanted } }, { providerMessageId: { in: wanted } }],
        },
        select: { id: true },
      }),
      prisma.mailboxHeldMessage.findFirst({
        where: { workspaceId: wsId, internetMessageId: { in: wanted } },
        select: { id: true },
      }),
    ]);
    return Boolean(entry || delivery || held);
  }

  async list(workspaceId, { status = 'held', limit = 200 } = {}) {
    const where = { workspaceId: Number(workspaceId) };
    if (status && status !== 'all') {
      const wanted = [...HOLD_STATUSES, 'skipped', 'attaching'].includes(status) ? status : 'held';
      // "Held" includes mail being filed right now (row.filing); a stale claim is put back first.
      if (wanted === 'held') await this.resetStaleClaims({ workspaceId });
      where.status = wanted === 'held' ? { in: [...QUEUE_STATUSES] } : wanted;
    }
    const rows = await prisma.mailboxHeldMessage.findMany({
      where,
      orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
      take: Math.min(Math.max(Number(limit) || 200, 1), 500),
      include: {
        connection: { select: { address: true } },
      },
    });
    // Hydrate the best-guess / resolved tickets in one query each (no relation
    // on the model — the ids are hints, not FKs, so a deleted ticket never
    // orphans a held row).
    const ticketIds = [...new Set(rows.flatMap((r) => [r.bestGuessTicketId, r.resolvedTicketId]).filter(Boolean))];
    const tickets = ticketIds.length
      ? await prisma.ticket.findMany({ where: { id: { in: ticketIds }, workspaceId: Number(workspaceId) }, select: TICKET_SUMMARY_SELECT })
      : [];
    const byId = new Map(tickets.map((t) => [t.id, t]));
    return rows.map((row) => presentHeld({
      ...row,
      bestGuessTicket: row.bestGuessTicketId ? byId.get(row.bestGuessTicketId) || null : null,
      resolvedTicket: row.resolvedTicketId ? byId.get(row.resolvedTicketId) || null : null,
    }));
  }

  /**
   * One held message with what a person needs to decide (17 Oct 2026, the
   * Tickets popup): the list row plus the email itself — sanitized HTML (the
   * page shows it in a sandboxed frame) and plain text — and a fuller look at
   * the best-guess ticket (requester, when it was opened, last activity).
   */
  async get(id, workspaceId) {
    const row = await prisma.mailboxHeldMessage.findFirst({
      where: { id: Number(id), workspaceId: Number(workspaceId) },
      include: { connection: { select: { address: true } } },
    });
    if (!row) throw new ValidationError('Held message not found');
    const ids = [row.bestGuessTicketId, row.resolvedTicketId].filter(Boolean);
    const tickets = ids.length
      ? await prisma.ticket.findMany({
        where: { id: { in: ids }, workspaceId: Number(workspaceId) },
        select: { ...TICKET_SUMMARY_SELECT, createdAt: true, updatedAt: true, requester: { select: { name: true, email: true } }, assignedTech: { select: { name: true } } },
      })
      : [];
    const byId = new Map(tickets.map((t) => [t.id, t]));
    const best = row.bestGuessTicketId ? byId.get(row.bestGuessTicketId) || null : null;
    const payload = row.emailPayload && typeof row.emailPayload === 'object' ? row.emailPayload : {};
    const { default: sanitizeHtml } = await import('sanitize-html');
    const { EMAIL_SANITIZE_OPTIONS } = await import('./notificationWorkflowSignatureService.js');
    const bodyHtml = row.bodyHtml ? sanitizeHtml(row.bodyHtml, EMAIL_SANITIZE_OPTIONS) : null;
    const presented = presentHeld({
      ...row,
      bestGuessTicket: best,
      resolvedTicket: row.resolvedTicketId ? byId.get(row.resolvedTicketId) || null : null,
    });
    return {
      ...presented,
      bodyHtml,
      bodyText: typeof payload.bodyText === 'string' ? payload.bodyText.slice(0, 50000) : (presented.snippet || null),
      hasAttachments: payload.hasAttachments === true,
      bestGuessTicket: presented.bestGuessTicket && best ? {
        ...presented.bestGuessTicket,
        createdAt: best.createdAt,
        updatedAt: best.updatedAt,
        requesterName: best.requester?.name || null,
        requesterEmail: best.requester?.email || null,
        assigneeName: best.assignedTech?.name || null,
      } : presented.bestGuessTicket,
    };
  }

  async count(workspaceId, status = 'held') {
    // "Held" counts mail being filed right now too: it is not done until the attach finishes.
    return prisma.mailboxHeldMessage.count({ where: { workspaceId: Number(workspaceId), status: status === 'held' ? { in: [...QUEUE_STATUSES] } : status } });
  }

  // ---- alert bursts grouped by device (QA 10-26 #3) --------------------------

  async getBurstFoldMode(workspaceId) {
    const raw = await Promise.resolve().then(() => settingsRepository.get(burstFoldKey(workspaceId))).catch(() => null);
    const mode = String(raw || '').trim().toLowerCase();
    return BURST_FOLD_MODES.includes(mode) ? mode : DEFAULT_BURST_FOLD_MODE;
  }

  async setBurstFoldMode(workspaceId, mode) {
    const next = String(mode || '').trim().toLowerCase();
    if (!BURST_FOLD_MODES.includes(next)) throw new ValidationError(`mode must be one of ${BURST_FOLD_MODES.join(', ')}`);
    await settingsRepository.set(burstFoldKey(workspaceId), next);
    return next;
  }

  /** Tickets the given senders opened in the last `hours`, newest first, with displayRef + requesterEmail. Never throws. */
  async _recentSenderTickets(workspaceId, senders, hours) {
    const list = [...new Set((senders || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean))].slice(0, 50);
    if (!list.length) return [];
    const rows = await Promise.resolve().then(() => prisma.ticket.findMany({
      where: {
        workspaceId: Number(workspaceId),
        createdAt: { gte: new Date(Date.now() - hours * 60 * 60 * 1000) },
        status: { notIn: ['Deleted', 'Spam'] },
        OR: list.map((email) => ({ requester: { is: { email: { equals: email, mode: 'insensitive' } } } })),
      },
      select: { ...TICKET_SUMMARY_SELECT, createdAt: true, occurrenceCount: true, requester: { select: { email: true } } },
      orderBy: { createdAt: 'desc' },
      take: 300,
    })).then((r) => (Array.isArray(r) ? r : [])).catch((err) => {
      logger.warn(`mailboxHoldService: recent sender tickets lookup failed (non-fatal): ${err.message}`);
      return [];
    });
    return rows.map((t) => ({ ...t, displayRef: ticketDisplayRef(t), requesterEmail: t.requester?.email || null }));
  }

  /**
   * The held queue as the review screens show it: one group per device that
   * sent three or more held mails (alert kinds inside, broken-sounding and new
   * kinds first), and every other row as before.
   */
  async listGroups(workspaceId, { limit = 500 } = {}) {
    const rows = await this.list(workspaceId, { status: 'held', limit });
    const senders = [...new Set(rows.map((r) => r.fromEmail).filter(Boolean))];
    const counts = senders.map((s) => [s, rows.filter((r) => r.fromEmail === s).length]);
    const busy = counts.filter(([, n]) => n >= GROUP_MIN_ROWS).map(([s]) => s);
    const tickets = busy.length ? await this._recentSenderTickets(workspaceId, busy, GROUP_TICKET_LOOKBACK_HOURS) : [];
    const { groups, singles } = groupHeldRows(rows, { tickets, people: await this._knownPeople(busy) });
    return { groups, singles, total: rows.length, mode: await this.getBurstFoldMode(workspaceId) };
  }

  /** Which of these senders are people on a team (a technician in any workspace). Never throws. */
  async _knownPeople(senders) {
    const list = [...new Set((senders || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean))].slice(0, 50);
    if (!list.length) return [];
    return Promise.resolve()
      .then(() => prisma.technician.findMany({ where: { email: { in: list, mode: 'insensitive' } }, select: { email: true }, take: 200 }))
      .then((rows) => (Array.isArray(rows) ? rows : []).map((r) => String(r.email || '').toLowerCase()).filter(Boolean))
      .catch(() => []);
  }

  /** occurrence_count / last_occurrence_* on the ticket the alerts were counted on (the AlertOccurrenceStrip reads them). */
  async _countOccurrences(ticketId, added, { lastAt, summary }) {
    const n = Math.max(0, Number(added) || 0);
    if (!n) return null;
    const current = await prisma.ticket.findUnique({ where: { id: Number(ticketId) }, select: { occurrenceCount: true, lastOccurrenceAt: true } });
    if (!current) return null;
    const count = (current.occurrenceCount > 0 ? current.occurrenceCount : 1) + n;
    const latest = current.lastOccurrenceAt && lastAt && new Date(current.lastOccurrenceAt) > new Date(lastAt) ? current.lastOccurrenceAt : (lastAt || new Date());
    await prisma.ticket.update({
      where: { id: Number(ticketId) },
      data: { occurrenceCount: count, lastOccurrenceAt: latest, lastOccurrenceSummary: String(summary || '').slice(0, 290) || null },
    });
    return count;
  }

  /**
   * A sender_burst row just written: does its alert kind already have a ticket
   * from the same device in the last 24 hours? Shadow records the answer on the
   * row (and makes that ticket the best guess); On counts the mail on the
   * ticket and files the row as attached. A first occurrence never gets here
   * (it became a ticket under the cap), a new kind finds no ticket, and a
   * broken-sounding kind whose ticket is closed stays held. Never throws.
   */
  async _burstFold(connection, rowId, data) {
    try {
      const mode = await this.getBurstFoldMode(connection.workspaceId);
      if (mode === 'off' || !data?.fromEmail) return null;
      const kindKey = alertKindKey(data.subject);
      if (!kindKey || kindKey.length < 8) return null;
      const attention = isAttentionKind(data.subject);
      const tickets = await this._recentSenderTickets(connection.workspaceId, [data.fromEmail], KIND_TICKET_LOOKBACK_HOURS);
      const target = kindTicketFor({ kindKey, attention, tickets });
      if (!target) return null;
      const fold = { mode, ticketId: target.id, displayRef: target.displayRef, kind: kindLabel([data.subject]) };
      const decision = { ...(data.decision || {}), details: { ...(data.decision?.details || {}), fold } };
      if (mode === 'shadow') {
        await prisma.mailboxHeldMessage.update({ where: { id: rowId }, data: { decision, bestGuessTicketId: target.id } });
        logger.info(`Burst grouping (shadow): held #${rowId} would have been counted on ${target.displayRef}`);
        return { status: 'held', fold };
      }
      await prisma.mailboxHeldMessage.update({
        where: { id: rowId },
        data: {
          decision, bestGuessTicketId: target.id, status: 'attached', resolvedTicketId: target.id,
          resolvedBy: FOLD_ACTOR.name, resolvedAt: new Date(),
        },
      });
      const count = await this._countOccurrences(target.id, 1, { lastAt: data.receivedAt, summary: data.subject }).catch(() => null);
      if (count && noteAtCount(count)) {
        const { default: ticketService } = await import('./ticketService.js');
        await ticketService.addPrivateNote(target.id, connection.workspaceId, {
          bodyText: `This alert has now arrived ${count} times from ${data.fromEmail}. The repeats came in a burst, so Ticket Pulse counted them here instead of holding each one for review. Each email is kept under Settings, Ticket Mailboxes, Unmatched replies (attached).`,
        }, FOLD_ACTOR, [], { systemNote: true }).catch((err) => logger.warn(`Burst grouping note on ${target.displayRef} failed (non-fatal): ${err.message}`));
      }
      logger.info(`Burst grouping: held #${rowId} counted on ${target.displayRef}${count ? ` (seen ${count} times)` : ''}`);
      return { status: 'attached', fold };
    } catch (err) {
      logger.warn(`Burst grouping skipped for held #${rowId} (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * One decision for many held mails ("attach all to TP-x", "discard all").
   * Attach of a single mail is the ordinary reply attach; attach of several
   * writes ONE internal note on the ticket listing what arrived (kinds and
   * counts) and counts them there — sixty alerts never become sixty replies,
   * sixty FreshService notes or sixty "reply received" workflow runs. The
   * emails themselves stay on their rows (status attached).
   */
  async bulk(workspaceId, ids, action, { ticketId = null, actor } = {}) {
    if (!['attach', 'discard'].includes(action)) throw new ValidationError('action must be attach or discard');
    const wanted = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!wanted.length) throw new ValidationError('ids are required');
    if (wanted.length > BULK_MAX) throw new ValidationError(`At most ${BULK_MAX} emails at a time`);
    // Attach also takes skipped mail (28 Nov 2026); discard is for held mail only.
    const open = action === 'attach' ? { in: [...ATTACHABLE_STATUSES] } : 'held';
    let rows = await prisma.mailboxHeldMessage.findMany({
      where: { id: { in: wanted }, workspaceId: Number(workspaceId), status: open },
      select: { id: true, subject: true, fromEmail: true, receivedAt: true, status: true },
      orderBy: { receivedAt: 'asc' },
    });
    if (!rows.length) throw new ValidationError('These emails were already dealt with');
    // A skipped mail Ticket Pulse sent itself is never added (review, 28 Nov 2026).
    const skippedIds = action === 'attach' ? rows.filter((r) => r.status === 'skipped').map((r) => r.id) : [];
    let refused = 0;
    if (skippedIds.length && rows.length > 1) {
      const full = await prisma.mailboxHeldMessage.findMany({ where: { id: { in: skippedIds }, workspaceId: Number(workspaceId) }, include: { connection: true } });
      const { default: ingest } = await import('./mailboxIngestService.js');
      const ours = new Set();
      for (const row of full || []) if (await this._ownMailProof(row, rehydrateEmail(row), ingest)) ours.add(row.id);
      refused = ours.size;
      rows = rows.filter((r) => !ours.has(r.id));
      if (!rows.length) throw new ValidationError('Ticket Pulse sent these itself, so they can’t be added to a ticket.');
    }
    const rowIds = rows.map((r) => r.id);
    const stamp = { resolvedBy: actorLabel(actor), resolvedAt: new Date() };

    if (action === 'discard') {
      const res = await prisma.mailboxHeldMessage.updateMany({ where: { id: { in: rowIds }, status: 'held' }, data: { status: 'discarded', ...stamp } });
      logger.info(`Held messages discarded in bulk by ${actorLabel(actor)}: ${res.count}`);
      return { action, count: res.count };
    }

    const ticket = await prisma.ticket.findFirst({ where: { id: Number(ticketId), workspaceId: Number(workspaceId) }, select: TICKET_SUMMARY_SELECT });
    if (!ticket) throw new ValidationError('Ticket not found in this workspace');
    if (String(ticket.status) === 'Deleted') throw new ValidationError('That ticket was deleted');
    const ref = ticketDisplayRef(ticket);
    if (rows.length === 1) {
      const one = await this.attach(rows[0].id, ticket.id, actor, { workspaceId });
      return { action, count: 1, ticket: one.ticket };
    }

    const tz = await this._workspaceTimeZone(workspaceId);
    const kinds = new Map();
    for (const r of rows) {
      const key = alertKindKey(r.subject);
      if (!kinds.has(key)) kinds.set(key, []);
      kinds.get(key).push(r.subject);
    }
    const senders = [...new Set(rows.map((r) => r.fromEmail).filter(Boolean))];
    const lines = [...kinds.values()].sort((a, b) => b.length - a.length).slice(0, 20).map((subs) => `- ${subs.length} × ${kindLabel(subs)}`);
    const text = [
      `${rows.length} held emails from ${senders.slice(0, 3).join(', ') || 'one sender'} were added here from Unmatched replies by ${actor?.name || actorLabel(actor)}.`,
      `They arrived between ${formatWhen(rows[0].receivedAt, tz)} and ${formatWhen(rows[rows.length - 1].receivedAt, tz)}.`,
      '',
      ...lines,
      ...(kinds.size > 20 ? [`- and ${kinds.size - 20} more kinds`] : []),
    ].join('\n');
    const { default: ticketService } = await import('./ticketService.js');
    await ticketService.addPrivateNote(ticket.id, Number(workspaceId), { bodyText: text }, actor || SYSTEM_ACTOR, [], { systemNote: true });
    const res = await prisma.mailboxHeldMessage.updateMany({
      where: { id: { in: rowIds }, status: open },
      data: { status: 'attached', resolvedTicketId: ticket.id, ...stamp },
    });
    const last = rows[rows.length - 1];
    await this._countOccurrences(ticket.id, res.count, { lastAt: last.receivedAt, summary: last.subject })
      .catch((err) => logger.warn(`Bulk attach: occurrence count on ${ref} failed (non-fatal): ${err.message}`));
    logger.info(`Held messages attached in bulk to ${ref} by ${actorLabel(actor)}: ${res.count}`);
    return { action, count: res.count, ticket: { id: ticket.id, displayRef: ref }, ...(refused ? { refused } : {}) };
  }

  async _workspaceTimeZone(workspaceId) {
    const ws = await Promise.resolve().then(() => prisma.workspace.findUnique({ where: { id: Number(workspaceId) }, select: { name: true, defaultTimezone: true } })).catch(() => null);
    return ws?.defaultTimezone || 'America/Vancouver';
  }

  async _requireHeld(id, workspaceId, { allow = ['held'] } = {}) {
    const row = await prisma.mailboxHeldMessage.findFirst({
      where: { id: Number(id), ...(workspaceId ? { workspaceId: Number(workspaceId) } : {}) },
      include: { connection: true },
    });
    if (!row) throw new ValidationError('Held message not found');
    if (!allow.includes(row.status)) throw new ValidationError(`This message was already ${row.status}`);
    if (!row.connection) throw new ValidationError('The mailbox this message arrived on is no longer connected');
    return row;
  }

  /** The proof that a stored mail is Ticket Pulse's own: the one intake kept on the row, else proven again now. */
  async _ownMailProof(held, email, ingest) {
    const stored = held?.decision && typeof held.decision === 'object' ? held.decision.details?.proof : null;
    if (stored) return String(stored);
    return typeof ingest?.provenOwnMailFor === 'function' ? ingest.provenOwnMailFor(held.connection, email) : null;
  }

  /** Is the row From any of our team mailboxes (any workspace, aliases, +tags)? Never throws. */
  async _fromOwnMailbox(held, email, ingest) {
    const from = String(held.fromEmail || email?.from || '').trim().toLowerCase();
    if (!from || typeof ingest?.isOwnMailboxAddress !== 'function') return false;
    return Boolean(await Promise.resolve().then(() => ingest.isOwnMailboxAddress(held.connection, from)).catch(() => false));
  }

  /**
   * `resolution` (cascade / backfill): { resolvedBy, decision } — resolvedBy names
   * what released the mail (e.g. cascade_from_held_<id>), and `decision` is merged
   * into the row's decision (decision.cascade says why).
   */
  async _resolve(id, { status, actor, ticketId = null, resolution = null, previousDecision = null }) {
    return prisma.mailboxHeldMessage.update({
      where: { id: Number(id) },
      data: {
        status,
        resolvedBy: resolution?.resolvedBy ? String(resolution.resolvedBy).slice(0, 255) : actorLabel(actor),
        resolvedAt: new Date(),
        resolvedTicketId: ticketId ? Number(ticketId) : null,
        ...(resolution?.decision ? {
          decision: { ...(previousDecision && typeof previousDecision === 'object' ? previousDecision : {}), ...resolution.decision },
        } : {}),
      },
    });
  }

  /**
   * Attach the held mail to an existing ticket as a reply: runs the ordinary
   * reply ingest (thread entry + Cc merge + attachments + FS mirror + SSE +
   * `ticket.reply_received`). `ticket.created` never fires here — attach is
   * a reply, not a create.
   *
   * A skipped mail can be added too (28 Nov 2026). One the mailbox sent itself
   * (a person's reply as the team mailbox in Outlook) is filed as the team's
   * public reply: no reopen, nothing sent, the ticket keeps its status. Any
   * other skipped mail is added exactly like held mail. A mail already on a
   * ticket (the same Message-ID) is never added twice.
   */
  async attach(id, ticketId, actor, {
    workspaceId = null, reopen = null, cascade = true, via = 'held_reply_attach', resolution = null,
    // Cascade followers (mail thread gaps review, 12 Dec 2026): see mailboxIngestService.ingestReply.
    quiet = false, skipCcMerge = false, privateNote = false,
  } = {}) {
    const held = await this._requireHeld(id, workspaceId, { allow: ATTACHABLE_STATUSES });
    const ticket = await prisma.ticket.findFirst({
      where: { id: Number(ticketId), workspaceId: held.workspaceId },
      include: { requester: { select: { id: true, email: true, name: true } } },
    });
    if (!ticket) throw new ValidationError('Ticket not found in this workspace');
    if (String(ticket.status) === 'Deleted') throw new ValidationError('That ticket was deleted');
    if (String(ticket.status) === 'Spam') throw new ValidationError('That ticket was marked as spam');
    // Review I5: one attach per row, whoever asks (two people, a cascade, an old and a new container).
    const previousStatus = held.status;
    if (!(await this._claim(held))) {
      throw new ValidationError('This e-mail is being added to a ticket already', { code: 'held_busy' });
    }
    try {
      return await this._attachClaimed({ ...held, status: previousStatus }, ticket, actor, { reopen, cascade, via, resolution, quiet, skipCcMerge, privateNote });
    } catch (err) {
      await this._unclaim(held, previousStatus);
      throw err;
    }
  }

  /**
   * Move the row to 'attaching' if it is still attachable; true when this caller
   * won it. The claim is stamped (resolvedAt = when, resolvedBy = 'attaching:<the
   * status it came from>') so resetStaleClaims can give a crashed claim back.
   * _resolve overwrites both when the attach finishes.
   */
  async _claim(held) {
    const res = await prisma.mailboxHeldMessage.updateMany({
      where: { id: held.id, status: { in: [...ATTACHABLE_STATUSES] } },
      data: { status: 'attaching', resolvedAt: new Date(), resolvedBy: `${CLAIM_TAG}${held.status === 'skipped' ? 'skipped' : 'held'}` },
    });
    return Number(res?.count) === 1;
  }

  /** A failed attach gives the row back as it was. Never throws. */
  async _unclaim(held, previousStatus) {
    await Promise.resolve()
      .then(() => prisma.mailboxHeldMessage.updateMany({
        where: { id: held.id, status: 'attaching' },
        data: { status: previousStatus || 'held', resolvedAt: null, resolvedBy: null },
      }))
      .catch((err) => logger.warn(`Held #${held.id} left in 'attaching' after a failed attach: ${err.message}`));
  }

  async _attachClaimed(held, ticket, actor, {
    reopen = null, cascade = true, via = 'held_reply_attach', resolution = null, quiet = false, skipCcMerge = false, privateNote = false,
  } = {}) {
    // Mail thread gaps (Dec 2026): held mail that answers this one follows it (received
    // order), with this decision's reopen choice (review C2).
    const releaseFollowers = async () => (cascade
      ? this.releaseRelated(held, ticket.id, { cause: `cascade_from_held_${held.id}`, triggeredBy: actorLabel(actor), reopen })
      : []);
    // The entry id goes on the row's cascade record, so Undo can find it.
    const resolveWith = (entry) => {
      const cascadeRecord = resolution?.decision?.cascade;
      const res = cascadeRecord && entry?.id ? { ...resolution, decision: { ...resolution.decision, cascade: { ...cascadeRecord, entryId: entry.id } } } : resolution;
      return { resolution: res, previousDecision: held.decision };
    };
    const extra = {
      ...(quiet ? { quiet: true } : {}),
      ...(skipCcMerge ? { skipCcMerge: true } : {}),
      ...(privateNote ? { privateNote: true } : {}),
    };

    const { default: mailboxIngestService, mailboxAuthor } = await import('./mailboxIngestService.js');
    const email = rehydrateEmail(held);
    if (held.status === 'skipped') {
      const filed = email.internetMessageId
        ? await prisma.ticketThreadEntry.findFirst({ where: { workspaceId: held.workspaceId, emailMessageId: email.internetMessageId }, select: { id: true, ticketId: true } })
        : null;
      if (filed) throw new ValidationError('This e-mail is already on a ticket');
      // Never our own mail as a reply (review, 28 Nov 2026): the proof intake stored, or proven again now.
      const proof = await this._ownMailProof(held, email, mailboxIngestService);
      if (proof) throw new ValidationError('Ticket Pulse sent this itself, so it can’t be added as a reply.', { code: 'sent_by_ticket_pulse', proof });
      // From any of our team mailboxes (this one, another, an alias): the mailbox's own
      // reply, never a requester reply (no "Requester replied", no copy to the agents).
      if (await this._fromOwnMailbox(held, email, mailboxIngestService)) {
        const connection = typeof mailboxIngestService._withAliases === 'function' ? await mailboxIngestService._withAliases(held.connection) : held.connection;
        const entry = await this._entryOnTicket(ticket, email) || await mailboxIngestService.ingestReply(held.connection, ticket, email, via, {
          mailboxAgent: mailboxAuthor(connection, email), ...extra,
        });
        const updated = await this._resolve(held.id, { status: 'attached', actor, ticketId: ticket.id, ...resolveWith(entry) });
        logger.info(`Skipped message #${held.id} (sent from ${email.from} in Outlook) attached to ${ticketDisplayRef(ticket)} as the team's reply by ${actorLabel(actor)}`);
        const released = await releaseFollowers();
        return { held: presentHeld(updated), entry, ticket: { id: ticket.id, displayRef: ticketDisplayRef(ticket) }, ...(released?.length ? { released } : {}) };
      }
    }
    // The author stays right (11 Nov 2026): held mail is mostly an agent's own (possible_follow_up,
    // agent_reply_no_requester). Attached without the agent it was stored as a requester's reply
    // from the agent's address, and "requester replied" reopened the ticket and told people a
    // customer had answered. With the agent, the ingest records the agent's public reply, already
    // delivered by Outlook, counted for first response, and fires no reply_received.
    const agent = await Promise.resolve()
      .then(async () => (await import('./agentIntakeService.js')).resolveAgentSender(held.workspaceId, email.from))
      .catch(() => null);
    // Mail review: reopen === false adds the mail to a closed ticket without reopening it.
    // Review I5: the same Message-ID already on this ticket is never written twice.
    const already = await this._entryOnTicket(ticket, email);
    const entry = already || await mailboxIngestService.ingestReply(held.connection, ticket, email, via, {
      ...(agent ? { agent } : {}),
      // The ticket's history names who chose that ("Added without reopening by …").
      ...(reopen === false ? { keepClosed: true, keptClosedBy: actor?.name || actor?.email || null } : {}),
      ...extra,
    });
    if (already) logger.info(`Held message #${held.id}: ${email.internetMessageId} is already on ${ticketDisplayRef(ticket)} (entry ${already.id}) — not written twice`);
    const updated = await this._resolve(held.id, { status: 'attached', actor, ticketId: ticket.id, ...resolveWith(entry) });
    logger.info(`Held message #${held.id} attached to ${ticketDisplayRef(ticket)} by ${actorLabel(actor)}`);
    const released = await releaseFollowers();
    return { held: presentHeld(updated), entry, ticket: { id: ticket.id, displayRef: ticketDisplayRef(ticket) }, ...(released?.length ? { released } : {}) };
  }

  /**
   * Claims that never finished (mail thread gaps review, Dec 2026): a process
   * that died between the claim and the end of the attach left the row in
   * 'attaching'. Older than CLAIM_STALE_MS, it goes back to the status it came
   * from (held, or skipped); a claim without a stamp goes back to held. Each
   * update is conditional on the row still being 'attaching' and stale, so two
   * instances running this at once cannot clash with each other or with a live
   * attach. Runs from the mailbox poll (once a minute) and before Mail review
   * reads its lists. One log line when anything moved. Never throws.
   * Returns the number of rows put back.
   */
  async resetStaleClaims({ workspaceId = null, now = Date.now() } = {}) {
    const cutoff = new Date(now - CLAIM_STALE_MS);
    const scope = workspaceId ? { workspaceId: Number(workspaceId) } : {};
    let total = 0;
    try {
      for (const back of ['held', 'skipped']) {
        const res = await prisma.mailboxHeldMessage.updateMany({
          where: { ...scope, status: 'attaching', resolvedBy: `${CLAIM_TAG}${back}`, resolvedAt: { lt: cutoff } },
          data: { status: back, resolvedAt: null, resolvedBy: null },
        });
        total += Number(res?.count) || 0;
      }
      const bare = await prisma.mailboxHeldMessage.updateMany({
        where: {
          ...scope,
          status: 'attaching',
          OR: [{ resolvedAt: null }, { resolvedAt: { lt: cutoff }, NOT: { resolvedBy: { startsWith: CLAIM_TAG } } }, { resolvedAt: { lt: cutoff }, resolvedBy: null }],
        },
        data: { status: 'held', resolvedAt: null, resolvedBy: null },
      });
      total += Number(bare?.count) || 0;
      if (total) logger.warn(`Held mail: ${total} "Add to ticket" claim(s) older than ${Math.round(CLAIM_STALE_MS / 60000)} minutes never finished — put back in the queue${workspaceId ? ` (workspace ${workspaceId})` : ''}`);
    } catch (err) {
      logger.warn(`Held mail: stale claims not reset (non-fatal): ${err.message}`);
    }
    return total;
  }

  /** The entry this mail already has on the ticket (same Message-ID), or null. Never throws. */
  async _entryOnTicket(ticket, email) {
    const mid = String(email?.internetMessageId || '').trim();
    if (!mid || !ticket?.id) return null;
    return Promise.resolve()
      .then(() => prisma.ticketThreadEntry.findFirst({
        where: { ticketId: ticket.id, emailMessageId: mid },
        select: { id: true, ticketId: true, authorType: true, incoming: true, isPrivate: true, actorEmail: true, bodyText: true, content: true },
      }))
      .catch(() => null);
  }

  /** Our own addresses for a connection (every mailbox of ours when the ingest can say; else the workspace's). Never throws. */
  async _ownAddressesFor(connection, workspaceId) {
    const out = new Set();
    try {
      const { default: ingest } = await import('./mailboxIngestService.js');
      if (connection && typeof ingest?._allOwnAddresses === 'function') {
        const conn = typeof ingest._withAliases === 'function' ? await ingest._withAliases(connection) : connection;
        for (const a of (await ingest._allOwnAddresses(conn)) || []) out.add(String(a).toLowerCase());
      }
    } catch { /* fall through to the workspace's mailboxes */ }
    if (connection?.address) out.add(String(connection.address).toLowerCase());
    const rows = await Promise.resolve()
      .then(() => prisma.mailboxConnection.findMany({ where: { workspaceId: Number(workspaceId) }, select: { address: true } }))
      .catch(() => []);
    for (const r of Array.isArray(rows) ? rows : []) if (r?.address) out.add(String(r.address).toLowerCase());
    return [...out];
  }

  /**
   * Held mail linked to the given seeds: answers one of their Message-IDs, or
   * shares one of their (mailbox, Outlook conversation) pairs. Held rows only.
   */
  async _heldFollowersOf(workspaceId, seeds, excludeIds = []) {
    const mids = [...new Set(seeds.map((s) => s.messageId).filter(Boolean))];
    const convs = seeds.filter((s) => s.conversationId && s.connectionId);
    const or = [
      ...mids.flatMap((mid) => [
        { emailPayload: { path: ['inReplyTo'], string_contains: mid } },
        { emailPayload: { path: ['references'], string_contains: mid } },
      ]),
      ...convs.map((c) => ({ connectionId: Number(c.connectionId), emailPayload: { path: ['conversationId'], equals: c.conversationId } })),
    ];
    if (!or.length) return [];
    const rows = await prisma.mailboxHeldMessage.findMany({
      where: {
        workspaceId: Number(workspaceId),
        status: 'held',
        // The same window as the conversation lookup (review C1): an old backlog never sweeps in.
        receivedAt: { gte: new Date(Date.now() - CONVERSATION_LOOKBACK_DAYS * 24 * 60 * 60 * 1000) },
        ...(excludeIds.length ? { id: { notIn: excludeIds } } : {}),
        OR: or,
      },
      select: {
        id: true, status: true, reason: true, connectionId: true, internetMessageId: true, receivedAt: true,
        fromEmail: true, toEmails: true, ccEmails: true, subject: true, emailPayload: true,
      },
      orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
      take: 100,
    });
    return Array.isArray(rows) ? rows : [];
  }

  /**
   * Cascade release (mail thread gaps, Dec 2026): `source` (a held row, or
   * { workspaceId, connectionId, internetMessageId, conversationId } for mail the
   * ingest just filed) is now on ticket `ticketId`. Every held mail of the same
   * workspace that answers it, directly or down a chain of held replies, or
   * shares its Outlook conversation in the same mailbox with someone on the ticket,
   * is added there in received order through the normal attach path (thread
   * entry, files, workflows exactly as a person's "Add to ticket"). Each row is
   * resolved by `cause` (cascade_from_held_<id>, cascade_from_entry_<id>) with
   * decision.cascade saying why; the ticket's history gets one row. At most
   * CASCADE_MAX rows. Never throws; a row that fails stays held for a person.
   * Returns [{ id, link }].
   *
   * Review (12 Dec 2026):
   *  - C1: a conversation link only when the conversation is on this ticket and no
   *    other (ticketsInConversation === [ticketId]); held rows older than the
   *    lookup window never move.
   *  - I1: a conversation link also needs one of the ticket's own outside people
   *    (requester, outside Cc/To) on the mail and the same peeled subject, and adds
   *    nobody to "Also for". Reference links keep the header-match Cc behaviour.
   *  - Agents-only mail (nobody outside the team on it) is added as a private note.
   *  - C2 / I4: followers are added quietly with the parent's reopen choice
   *    (`reopen === false` keeps a closed ticket closed); then ONE
   *    "Requester replied" fires for the newest requester-side follower, never
   *    when the parent was added without reopening.
   */
  async releaseRelated(source, ticketId, {
    cause = null, triggeredBy = null, actor = CONVERSATION_ACTOR, max = CASCADE_MAX, reopen = null,
    // Review N2: a cascade cut short at the per-poll cap continues from the mail it released.
    extraSeeds = [],
  } = {}) {
    const released = [];
    try {
      const workspaceId = Number(source?.workspaceId);
      if (!workspaceId || !Number(ticketId)) return released;
      const tid = Number(ticketId);
      let own = null;
      let customers = null;
      let ticketRow;
      const ownList = async () => { if (!own) own = await this._ownAddressesFor(source?.connection || null, workspaceId); return own; };
      const onlyThisTicket = new Map();
      const conversationIsOnlyHere = async (connectionId, conversationId) => {
        const key = `${connectionId}\u0000${conversationId}`;
        if (!onlyThisTicket.has(key)) {
          const found = await ticketsInConversation({ workspaceId, connectionId, conversationId });
          onlyThisTicket.set(key, found.length === 1 && Number(found[0].ticket.id) === tid);
        }
        return onlyThisTicket.get(key);
      };
      const seedOf = (row) => {
        const payload = row?.emailPayload && typeof row.emailPayload === 'object' ? row.emailPayload : {};
        const rawId = String(row?.internetMessageId || payload.internetMessageId || '');
        return {
          id: row?.id ? Number(row.id) : null,
          messageId: rawId.startsWith('graph:') ? null : normalizeMessageId(rawId),
          conversationId: conversationIdOf(row?.conversationId ? row : payload),
          connectionId: Number(row?.connectionId) || null,
        };
      };
      const carried = (Array.isArray(extraSeeds) ? extraSeeds : []).filter((s) => s && (s.messageId || s.conversationId));
      const visited = new Set([...(source?.id ? [Number(source.id)] : []), ...carried.map((s) => Number(s.id)).filter(Boolean)]);
      const picked = new Map();
      let frontier = [seedOf(source), ...carried];
      for (let round = 0; round < CASCADE_ROUNDS && frontier.length && picked.size < max; round += 1) {
        const rows = await this._heldFollowersOf(workspaceId, frontier, [...visited]);
        const next = [];
        for (const row of rows) {
          if (visited.has(row.id) || row.status !== 'held' || picked.size >= max) continue;
          const payload = row.emailPayload && typeof row.emailPayload === 'object' ? row.emailPayload : {};
          const refs = referenceIdsOf(payload);
          const parent = frontier.find((s) => s.messageId && refs.includes(s.messageId));
          const cid = conversationIdOf(payload);
          const sameConversation = !parent && cid && frontier.find((s) => s.conversationId === cid && s.connectionId === Number(row.connectionId));
          if (!parent && !sameConversation) continue;
          if (NEVER_CASCADE_REASONS.includes(row.reason)) { visited.add(row.id); continue; }
          const mail = { ...payload, from: payload.from || row.fromEmail, to: payload.to || row.toEmails, cc: payload.cc || row.ccEmails };
          let link = { kind: 'reference', fromHeldId: parent?.id ?? null };
          if (!parent) {
            if (!CONVERSATION_CASCADE_REASONS.includes(row.reason)) continue;
            if (!(await conversationIsOnlyHere(Number(row.connectionId), cid))) continue;
            if (ticketRow === undefined) {
              ticketRow = await Promise.resolve().then(() => prisma.ticket.findFirst({ where: { id: tid, workspaceId }, select: { id: true, subject: true } })).catch(() => null);
            }
            const subject = normalizeThreadSubject(row.subject || payload.subject);
            if (!ticketRow || !isDistinctiveSubject(subject) || normalizeThreadSubject(ticketRow.subject) !== subject) continue;
            if (!customers) customers = (await ticketCustomers(workspaceId, [tid], await ownList())).get(tid) || new Set();
            // Review N1: the person in common must be outside the team (an agent-requester does not count).
            const outsideHere = new Set(await outsidePeople(workspaceId, mail, await ownList()));
            const shared = sharedParticipants(mailParticipants(mail), customers, await ownList()).filter((a) => outsideHere.has(a));
            if (!shared.length) continue;
            link = { kind: 'conversation', fromHeldId: sameConversation.id ?? null, shared: shared.slice(0, 5) };
          }
          // Nobody outside the team on it: a private note for the team, never a public reply.
          link.privateNote = !(await outsidePeople(workspaceId, mail, await ownList())).length;
          visited.add(row.id);
          picked.set(row.id, { row, link });
          next.push(seedOf(row));
        }
        frontier = next;
      }
      if (!picked.size) return released;
      const at = new Date().toISOString();
      const keepClosed = reopen === false;
      const ordered = [...picked.values()].sort((a, b) => (new Date(a.row.receivedAt || 0) - new Date(b.row.receivedAt || 0)) || a.row.id - b.row.id);
      let newestRequester = null;
      for (const { row, link } of ordered) {
        try {
          const res = await this.attach(row.id, tid, actor, {
            workspaceId,
            cascade: false,
            via: 'held_cascade',
            reopen: keepClosed ? false : null,
            quiet: true,
            skipCcMerge: link.kind === 'conversation',
            privateNote: link.privateNote === true,
            resolution: {
              resolvedBy: cause || `cascade_from_held_${link.fromHeldId ?? 'mail'}`,
              decision: {
                cascade: {
                  cause: cause || null, link: link.kind, fromHeldId: link.fromHeldId ?? null, ...(link.shared ? { shared: link.shared } : {}),
                  ...(link.privateNote ? { privateNote: true } : {}), ...(keepClosed ? { keptClosed: true } : {}), triggeredBy: triggeredBy || null, at,
                },
              },
            },
          });
          const entry = res?.entry || null;
          released.push({ id: row.id, link: link.kind, entryId: entry?.id ?? null, seed: seedOf(row) });
          if (entry && entry.authorType === 'requester' && entry.incoming !== false && !entry.isPrivate) newestRequester = { row, entry };
        } catch (err) {
          logger.warn(`Held #${row.id} not released to ticket ${ticketId} (${cause || 'cascade'}): ${err.message} — it stays for a person`);
        }
      }
      if (released.length) {
        logger.info(`Held mail released to ticket ${ticketId} (${cause || 'cascade'}${triggeredBy ? `, after ${triggeredBy}` : ''}): ${released.map((r) => `#${r.id} (${r.link})`).join(', ')}`);
        await import('./ticketActivityRepository.js')
          .then(({ default: activity }) => activity.create({
            ticketId: tid,
            activityType: 'held_mail_released',
            performedBy: actor?.name || 'Ticket Pulse',
            performedAt: new Date(),
            details: {
              source: 'mail_review', cause: cause || null, triggeredBy: triggeredBy || null, heldIds: released.map((r) => r.id),
              links: released.map((r) => ({ id: r.id, link: r.link, entryId: r.entryId })), ...(keepClosed ? { keptClosed: true } : {}),
            },
          }))
          .catch((err) => logger.warn(`Held-mail release history not written for ticket ${ticketId} (non-fatal): ${err.message}`));
        // ONE "Requester replied" for the lot (review I4), never after "add without reopening" (C2).
        if (newestRequester && !keepClosed) {
          const { default: ingest } = await import('./mailboxIngestService.js');
          const ticket = await Promise.resolve().then(() => prisma.ticket.findFirst({ where: { id: tid, workspaceId }, include: { requester: { select: { id: true, email: true, name: true } } } })).catch(() => null);
          if (ticket && typeof ingest?.emitCascadeReply === 'function') {
            await ingest.emitCascadeReply(ticket, newestRequester.entry, rehydrateEmail(newestRequester.row), {
              releasedEntryIds: released.map((r) => r.entryId),
            });
          }
        }
      }
    } catch (err) {
      logger.warn(`Held-mail cascade for ticket ${ticketId} stopped (non-fatal): ${err.message}`);
    }
    return released;
  }

  /**
   * One-off repair (mail thread gaps, Dec 2026): held mail that belongs to a
   * ticket's conversation, found and (unless `dryRun`) added to it in received
   * order. A held mail belongs when:
   *   - its In-Reply-To / References name a message on the ticket (a thread
   *     entry, or held mail already filed on it), or a held mail that belongs;
   *   - it shares a (mailbox, Outlook conversation) with the ticket's mail and
   *     someone on it is on the ticket. Entries ingested before conversation ids
   *     were kept are looked up in the mailbox (Graph, `useGraph`), and stamped
   *     when not a dry run; held mail that belongs adds its own conversation;
   *   - a person named it in `heldIds` (it still needs one of the links above,
   *     or it is added on that person's word: dry-run first and read the plan).
   * `conversationIds` adds Outlook conversation ids a person found themselves.
   * Review I7 (12 Dec 2026): held mail is read newest first and every named row
   * is always read (`heldIdsNotFound` / `heldIdsNotHeld` say what was not
   * usable); mail is added quietly and keeps a closed ticket closed unless
   * `reopen: true` (then ONE "Requester replied" for the newest requester mail);
   * `otherTickets` lists other tickets the conversation is on, and a real run is
   * refused while there are any unless the mails are named in `heldIds`.
   * Returns { ticket, dryRun, plan, attached, failed, unlinked, otherTickets,
   * heldIdsNotFound, heldIdsNotHeld, conversations, graph }.
   */
  async conversationBackfill(ticketId, workspaceId, {
    dryRun = true, actor = null, heldIds = [], conversationIds = [], useGraph = true, reopen = false,
  } = {}) {
    const ws = Number(workspaceId);
    const ticket = await prisma.ticket.findFirst({ where: { id: Number(ticketId), workspaceId: ws }, select: TICKET_SUMMARY_SELECT });
    if (!ticket) throw new ValidationError('Ticket not found in this workspace');
    if (['Deleted', 'Spam'].includes(String(ticket.status))) throw new ValidationError(`That ticket is ${String(ticket.status).toLowerCase()}`);
    const explicit = new Set((Array.isArray(heldIds) ? heldIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0));
    const heldSelect = {
      id: true, connectionId: true, internetMessageId: true, subject: true, fromEmail: true, fromName: true,
      toEmails: true, ccEmails: true, receivedAt: true, reason: true, status: true, emailPayload: true,
    };
    const [entries, filed, connections, recent, named] = await Promise.all([
      prisma.ticketThreadEntry.findMany({
        where: { ticketId: ticket.id, emailMessageId: { not: null } },
        select: { id: true, emailMessageId: true, source: true, rawPayload: true },
        orderBy: { occurredAt: 'asc' },
        take: 500,
      }),
      prisma.mailboxHeldMessage.findMany({
        where: { workspaceId: ws, resolvedTicketId: ticket.id, status: { in: ['attached', 'created'] } },
        select: { id: true, internetMessageId: true, connectionId: true, emailPayload: true },
        take: 200,
      }),
      prisma.mailboxConnection.findMany({ where: { workspaceId: ws }, select: { id: true, workspaceId: true, address: true } }),
      prisma.mailboxHeldMessage.findMany({
        where: { workspaceId: ws, status: 'held' },
        select: heldSelect,
        orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
        take: 1000,
      }),
      explicit.size
        ? prisma.mailboxHeldMessage.findMany({ where: { workspaceId: ws, id: { in: [...explicit] } }, select: heldSelect })
        : [],
    ]);
    const namedRows = Array.isArray(named) ? named : [];
    const heldIdsNotFound = [...explicit].filter((id) => !namedRows.some((r) => r.id === id));
    const heldIdsNotHeld = namedRows.filter((r) => r.status !== 'held').map((r) => ({ heldId: r.id, status: r.status }));
    const held = [...(Array.isArray(recent) ? recent : [])];
    for (const r of namedRows) if (r.status === 'held' && !held.some((h) => h.id === r.id)) held.push(r);
    const knownIds = new Set();
    const pairs = new Map();
    const addPair = (connectionId, conversationId, from) => {
      const cid = String(conversationId || '').trim();
      const conn = Number(connectionId);
      if (!cid || !conn) return false;
      const key = `${conn}\u0000${cid}`;
      if (pairs.has(key)) return false;
      pairs.set(key, { connectionId: conn, conversationId: cid, from });
      return true;
    };
    for (const e of entries || []) {
      const mid = normalizeMessageId(e.emailMessageId);
      if (mid) knownIds.add(mid);
      const stamp = e.rawPayload?.mailThread;
      if (stamp) addPair(stamp.connectionId, stamp.conversationId, `entry ${e.id}`);
    }
    for (const f of filed || []) {
      const mid = normalizeMessageId(f.internetMessageId);
      if (mid) knownIds.add(mid);
      addPair(f.connectionId, conversationIdOf(f.emailPayload || {}), `held #${f.id}`);
    }
    for (const cid of Array.isArray(conversationIds) ? conversationIds : []) {
      for (const c of connections || []) addPair(c.id, cid, 'given');
    }
    // Entries from before conversation ids were kept: ask the mailbox (read-only).
    const graph = { looked: 0, found: 0, stamped: 0 };
    const stamps = [];
    if (useGraph && (connections || []).length) {
      const unstamped = (entries || []).filter((e) => e.source === 'email_inbound' && !e.rawPayload?.mailThread);
      const { default: graphMailClient } = await import('../integrations/graphMailClient.js');
      if (typeof graphMailClient?.conversationIdForInternetMessageId === 'function') {
        for (const e of unstamped) {
          if (graph.looked >= BACKFILL_GRAPH_LOOKUPS) break;
          for (const c of connections) {
            if (graph.looked >= BACKFILL_GRAPH_LOOKUPS) break;
            graph.looked += 1;
            const cid = await Promise.resolve()
              .then(() => graphMailClient.conversationIdForInternetMessageId(c.address, e.emailMessageId))
              .catch(() => null);
            if (!cid) continue;
            graph.found += 1;
            addPair(c.id, cid, `mailbox ${c.address}`);
            stamps.push({ entry: e, mailThread: { connectionId: c.id, conversationId: cid } });
            break;
          }
        }
      }
    }
    // The ticket's own outside people (requester, outside Cc/To), never an agent or a mailbox of ours (I1, I6).
    const own = await this._ownAddressesFor(connections?.[0] || null, ws);
    const customers = (await ticketCustomers(ws, [ticket.id], own)).get(ticket.id) || new Set();
    const ticketSubject = normalizeThreadSubject(ticket.subject);
    const linked = new Map();
    const unlinked = [];
    for (let round = 0, changed = true; changed && round < 25; round += 1) {
      changed = false;
      for (const row of held || []) {
        if (linked.has(row.id)) continue;
        const payload = row.emailPayload && typeof row.emailPayload === 'object' ? row.emailPayload : {};
        const isNamed = explicit.has(row.id);
        if (NEVER_CASCADE_REASONS.includes(row.reason) && !isNamed) continue;
        const ref = referenceIdsOf(payload).find((r) => knownIds.has(r));
        const cid = conversationIdOf(payload);
        const pair = cid ? pairs.get(`${Number(row.connectionId)}\u0000${cid}`) : null;
        const mail = { ...payload, from: payload.from || row.fromEmail, to: payload.to || row.toEmails, cc: payload.cc || row.ccEmails };
        let link = null;
        if (ref) link = { kind: 'reference', messageId: ref };
        else if (pair) {
          const outsideHere = new Set(await outsidePeople(ws, mail, own));
          const shared = sharedParticipants(mailParticipants(mail), customers, own).filter((a) => outsideHere.has(a));
          const sameSubject = isDistinctiveSubject(ticketSubject) && normalizeThreadSubject(row.subject || payload.subject) === ticketSubject;
          if ((shared.length && sameSubject) || isNamed) link = { kind: 'conversation', shared: shared.slice(0, 5), from: pair.from };
          else if (!unlinked.includes(row.id)) unlinked.push(row.id);
        } else if (isNamed) link = { kind: 'named' };
        if (!link) continue;
        link.privateNote = !(await outsidePeople(ws, mail, own)).length;
        linked.set(row.id, { row, link });
        const mid = normalizeMessageId(row.internetMessageId);
        if (mid) knownIds.add(mid);
        if (cid) addPair(row.connectionId, cid, `held #${row.id}`);
        changed = true;
      }
    }
    // Other tickets the conversation lives on (review I7): shown, and a real run waits for named mails.
    const others = new Map();
    for (const p of pairs.values()) {
      for (const f of await ticketsInConversation({ workspaceId: ws, connectionId: p.connectionId, conversationId: p.conversationId })) {
        if (Number(f.ticket.id) !== ticket.id) others.set(f.ticket.id, { id: f.ticket.id, displayRef: ticketDisplayRef(f.ticket), subject: f.ticket.subject || null });
      }
    }
    const linkedOrdered = [...linked.values()].sort((a, b) => (new Date(a.row.receivedAt || 0) - new Date(b.row.receivedAt || 0)) || a.row.id - b.row.id);
    // Review N7: when the conversation is on other tickets too, only the mails a person named are added.
    const onlyNamed = others.size > 0;
    const plan = linkedOrdered.map(({ row, link }) => ({
      heldId: row.id, receivedAt: row.receivedAt, from: row.fromEmail, fromName: row.fromName || null, subject: row.subject, reason: row.reason, link,
      willAttach: !onlyNamed || explicit.has(row.id),
    }));
    const ordered = linkedOrdered.filter(({ row }) => !onlyNamed || explicit.has(row.id));
    const result = {
      ticket: { id: ticket.id, displayRef: ticketDisplayRef(ticket), subject: ticket.subject, status: ticket.status },
      dryRun: Boolean(dryRun),
      reopen: reopen === true,
      plan,
      attached: [],
      failed: [],
      unlinked: unlinked.filter((id) => !linked.has(id)),
      otherTickets: [...others.values()],
      ...(onlyNamed ? { onlyNamed: true, note: 'This conversation is on other tickets too: a real run adds only the e-mails named in heldIds (plan rows with willAttach: true).' } : {}),
      heldIdsNotFound,
      heldIdsNotHeld,
      conversations: [...pairs.values()].map((p) => ({ connectionId: p.connectionId, conversationId: `${p.conversationId.slice(0, 12)}…`, from: p.from })),
      graph,
    };
    if (dryRun) return result;
    if (result.otherTickets.length && !explicit.size) {
      throw new ValidationError(
        `This conversation is also on ${result.otherTickets.map((t) => t.displayRef).join(', ')}. Read the dry run and name the e-mails to add in heldIds.`,
        { code: 'conversation_on_other_tickets', otherTickets: result.otherTickets },
      );
    }

    const who = actor || SYSTEM_ACTOR;
    for (const s of stamps) {
      const rawPayload = { ...(s.entry.rawPayload && typeof s.entry.rawPayload === 'object' ? s.entry.rawPayload : {}), mailThread: s.mailThread };
      const ok = await Promise.resolve().then(() => prisma.ticketThreadEntry.update({ where: { id: s.entry.id }, data: { rawPayload } })).then(() => true).catch(() => false);
      if (ok) graph.stamped += 1;
    }
    const at = new Date().toISOString();
    let newestRequester = null;
    const entryIds = [];
    for (const { row, link } of ordered) {
      try {
        // Quiet by default (days-old mail): no event per mail, and a closed ticket stays closed.
        const res = await this.attach(row.id, ticket.id, who, {
          workspaceId: ws,
          cascade: false,
          via: 'held_backfill',
          quiet: true,
          reopen: reopen === true ? null : false,
          skipCcMerge: link.kind === 'conversation',
          privateNote: link.privateNote === true,
          resolution: {
            resolvedBy: actorLabel(who),
            decision: { cascade: { cause: `conversation_backfill_ticket_${ticket.id}`, link: link.kind, ...(link.shared ? { shared: link.shared } : {}), ...(link.privateNote ? { privateNote: true } : {}), triggeredBy: actorLabel(who), at } },
          },
        });
        result.attached.push(row.id);
        if (res?.entry?.id) entryIds.push(res.entry.id);
        if (res?.entry && res.entry.authorType === 'requester' && res.entry.incoming !== false && !res.entry.isPrivate) newestRequester = { row, entry: res.entry };
      } catch (err) {
        result.failed.push({ heldId: row.id, error: String(err.message).slice(0, 300) });
      }
    }
    if (result.attached.length) {
      await import('./ticketActivityRepository.js')
        .then(({ default: activity }) => activity.create({
          ticketId: ticket.id,
          activityType: 'held_mail_released',
          performedBy: who?.name || actorLabel(who),
          performedAt: new Date(),
          details: { source: 'conversation_backfill', cause: 'conversation_backfill', triggeredBy: actorLabel(who), heldIds: result.attached, links: plan.filter((p) => result.attached.includes(p.heldId)).map((p) => ({ id: p.heldId, link: p.link.kind })), reopen: reopen === true },
        }))
        .catch((err) => logger.warn(`Backfill history not written for ${ticketDisplayRef(ticket)} (non-fatal): ${err.message}`));
      if (reopen === true && newestRequester) {
        const { default: ingest } = await import('./mailboxIngestService.js');
        const full = await Promise.resolve().then(() => prisma.ticket.findFirst({ where: { id: ticket.id, workspaceId: ws }, include: { requester: { select: { id: true, email: true, name: true } } } })).catch(() => null);
        if (full && typeof ingest?.emitCascadeReply === 'function') {
          await ingest.emitCascadeReply(full, newestRequester.entry, rehydrateEmail(newestRequester.row), { via: 'held_backfill', releasedEntryIds: entryIds });
        }
      }
    }
    logger.info(`Conversation backfill on ${ticketDisplayRef(ticket)} by ${actorLabel(who)}: ${result.attached.length} added, ${result.failed.length} failed, ${graph.stamped} entries stamped${reopen === true ? '' : ' (quiet)'}`);
    return result;
  }

  /**
   * Create a new ticket from the held mail through the ordinary new-ticket
   * path. `requesterEmail` (the "Create ticket for <address>" chooser) is
   * passed as `forcedRequester`; the ingest service otherwise takes the
   * sender. Tagged `createdVia: 'held_reply'` for workflow conditions.
   */
  async createTicket(id, { requesterEmail = null, actor, workspaceId = null } = {}) {
    const held = await this._requireHeld(id, workspaceId, { allow: ATTACHABLE_STATUSES });
    const forcedRequester = String(requesterEmail || '').trim().toLowerCase() || null;
    if (forcedRequester && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(forcedRequester)) {
      throw new ValidationError('requesterEmail must be a valid email address');
    }

    const { default: mailboxIngestService } = await import('./mailboxIngestService.js');
    // A skipped mail becomes a ticket only when it did not come from one of our
    // own mailboxes (28 Nov 2026): no tickets are made from our own mail.
    if (held.status === 'skipped' && await mailboxIngestService.isOwnMailboxAddress(held.connection, held.fromEmail || held.emailPayload?.from)) {
      throw new ValidationError('This e-mail came from one of our own team mailboxes, so it cannot become a ticket. Add it to a ticket instead.', {
        code: 'own_mailbox_sender', sender: String(held.fromEmail || '').toLowerCase(),
      });
    }
    const email = rehydrateEmail(held);
    const ticket = await mailboxIngestService.createTicketFromEmail(held.connection, email, {
      kind: 'fresh',
      forcedRequester,
      createdVia: 'held_reply',
      heldMessageId: held.id,
      resolvedBy: actorLabel(actor),
    });
    const updated = await this._resolve(held.id, { status: 'created', actor, ticketId: ticket?.id || null });
    logger.info(`Held message #${held.id} became ${ticket?.displayRef || ticketDisplayRef(ticket || {})} by ${actorLabel(actor)}${forcedRequester ? ` (requester ${forcedRequester})` : ''}`);
    // Mail thread gaps (Dec 2026): the held replies to it follow onto the new ticket.
    const released = ticket?.id ? await this.releaseRelated(held, ticket.id, { cause: `cascade_from_held_${held.id}`, triggeredBy: actorLabel(actor) }) : [];
    return { held: presentHeld(updated), ticket, ...(released?.length ? { released } : {}) };
  }

  async discard(id, actor, { workspaceId = null } = {}) {
    const held = await this._requireHeld(id, workspaceId);
    const updated = await this._resolve(held.id, { status: 'discarded', actor });
    logger.info(`Held message #${held.id} discarded by ${actorLabel(actor)}`);
    return presentHeld(updated);
  }

  /**
   * Workspace admins for the daily digest: workspace_access rows with role
   * admin, else the global admin_emails setting / ADMIN_EMAILS env.
   */
  async _digestRecipients(workspaceId) {
    const { reportRecipients } = await import('./reportRecipients.js');
    const all = await reportRecipients(workspaceId);
    const out = await this._digestOptOuts(workspaceId);
    return out.size ? all.filter((email) => !out.has(String(email).toLowerCase())) : all;
  }

  /**
   * QA 11-12 #1: people who switched the digest off for themselves in this
   * workspace (Mail & alerts; the per-user preference `mail.heldDigest` = 'off').
   * A failed read leaves everyone in: a digest too many beats held mail nobody hears about.
   */
  async _digestOptOuts(workspaceId) {
    const rows = await Promise.resolve()
      .then(() => prisma.userPreference.findMany({
        where: { workspaceId: Number(workspaceId), key: HELD_DIGEST_PREF_KEY },
        select: { ownerEmail: true, value: true },
        take: 500,
      }))
      .catch(() => []);
    return new Set((rows || []).filter((r) => r?.value === 'off').map((r) => String(r.ownerEmail || '').trim().toLowerCase()).filter(Boolean));
  }

  /**
   * Daily digest (RL-4): one email per workspace whose hold queue is
   * non-empty, to that workspace's admins. Rides the scheduler's 08:00 job.
   * Never throws.
   */
  async sendDailyDigests({ appUrl = process.env.FRONTEND_URL || process.env.APP_URL || '' } = {}) {
    const sent = [];
    try {
      // Stale "Add to ticket" claims are back in the queue before anyone is told what waits.
      await this.resetStaleClaims();
      const grouped = await prisma.mailboxHeldMessage.groupBy({
        by: ['workspaceId'],
        where: { status: { in: [...QUEUE_STATUSES] } },
        _count: { _all: true },
      });
      if (!grouped.length) return { sent };
      const { sendTransactionalEmail } = await import('./transactionalEmailService.js');
      for (const group of grouped) {
        const workspaceId = group.workspaceId;
        const count = group._count._all;
        const to = await this._digestRecipients(workspaceId);
        if (!to.length) {
          logger.warn(`Mailbox hold digest: workspace ${workspaceId} has ${count} held message(s) but nobody to tell (no admins, or every one of them switched the digest off)`);
          continue;
        }
        // Grouped per sender (QA 10-26 #3): 103 flat lines from two NAS units
        // became two paragraphs. Plain e-mail style, every colour explicit.
        const { groups, singles } = await this.listGroups(workspaceId);
        const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true, defaultTimezone: true } }).catch(() => null);
        // Straight to this workspace's Mail review page (11 Nov 2026; it used to point at Settings).
        const link = appUrl ? `${String(appUrl).replace(/\/$/, '')}/tickets/mail-review?ws=${workspaceId}` : 'Tickets → Mail review';
        // The rows themselves, so a person's subjects can be listed under their name.
        const rows = groups.some((g) => g.senderKind !== 'automated') ? await this.list(workspaceId, { status: 'held', limit: 500 }) : [];
        const { subject, html } = buildHoldDigest({
          workspaceName: workspace?.name || `Workspace ${workspaceId}`,
          count,
          groups,
          singles,
          rows,
          link,
          linkIsUrl: Boolean(appUrl),
          // Where each person switches this e-mail off for themselves (QA 11-12 #1).
          prefsLink: appUrl ? `${String(appUrl).replace(/\/$/, '')}/mail-alerts?ws=${workspaceId}` : null,
          timeZone: workspace?.defaultTimezone || 'America/Vancouver',
        });
        const result = await sendTransactionalEmail({
          workspaceId,
          to,
          subject,
          html,
          label: 'mailbox-hold-digest',
        });
        sent.push({ workspaceId, count, recipients: to.length, sent: result.sent === true, via: result.via || null });
      }
    } catch (err) {
      logger.warn(`Mailbox hold digest failed (non-fatal): ${err.message}`);
    }
    return { sent };
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** "Fri 23 Oct, 8:52 AM" in the workspace's time zone, 12-hour like the app and every other e-mail. */
export function formatWhen(value, timeZone = 'America/Vancouver') {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true,
    }).formatToParts(d).map((p) => [p.type, p.value]));
    return `${parts.weekday} ${parts.day} ${parts.month}, ${parts.hour}:${parts.minute} ${parts.dayPeriod}`;
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
}

/** "Fri 23 Oct, 08:53 to 09:52", or two full stamps across midnight. */
export function formatSpan(from, to, timeZone = 'America/Vancouver') {
  const a = formatWhen(from, timeZone);
  const b = formatWhen(to, timeZone);
  if (!a || a === b) return a || b;
  const [dayA, timeA] = a.split(', ');
  const [dayB, timeB] = b.split(', ');
  return dayA === dayB ? `${dayA}, ${timeA} to ${timeB}` : `${a} to ${b}`;
}

// Why a mail is waiting, in plain words (the digest and the review list say the same thing).
export const REASON_WORDS = {
  unknown_reference: 'a reply to a conversation that has no ticket here',
  agent_reply_no_requester: 'a team member’s own e-mail, and it is not clear who it is for',
  ambiguous_sender: 'it is not clear who the request is from',
  policy_replies_only: 'this mailbox only takes replies',
  ambiguous_ticket: 'more than one ticket matches',
  sender_burst: 'many look-alike e-mails arrived at once, so the extra ones wait',
  ingest_error: 'it could not be filed',
  meeting_invite: 'a meeting invite',
  junk_folder: 'Outlook put it in the Junk folder',
  possible_follow_up: 'it looks like a follow-up to an existing ticket',
  own_mailbox_requester: 'it would have been a ticket for one of our own team mailboxes',
};

const FONT = "font-family:Calibri,'Segoe UI',Arial,sans-serif;";
const P = `${FONT}font-size:14px;line-height:20px;color:#1f2937;margin:0 0 12px;`;
const LI = `${FONT}font-size:14px;line-height:20px;color:#1f2937;margin:0 0 4px;`;
const MUTED = 'color:#6b7280;';
const RED = 'color:#b91c1c;font-weight:bold;';
const KINDS_SHOWN = 6;
const SUBJECTS_SHOWN = 6;
const SINGLES_SHOWN = 15;

const mails = (n) => `${n} ${n === 1 ? 'e-mail' : 'e-mails'}`;
const reasonWords = (reason) => REASON_WORDS[reason] || String(reason || '').replace(/_/g, ' ');

/** The reason most of a sender's held e-mails share. */
function commonReason(rows) {
  const tally = new Map();
  for (const r of rows) tally.set(r.reason, (tally.get(r.reason) || 0) + 1);
  return [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

/**
 * The daily Held e-mail digest (pure, so a test can read it): a plain e-mail,
 * no card, no gradient, explicit colours, Outlook-safe.
 *
 * 11 Nov 2026: a colleague with several held e-mails was announced as "alert
 * bursts from 2 devices". People are now listed as people ("Alex Rivera: 11
 * e-mails", their subjects, and why they wait in plain words). Only senders
 * that really are automated (`senderKind: 'automated'`) get the alert-kind
 * list, and the subject line says what is waiting.
 * `rows` (optional): the held rows, so a person's subjects can be listed.
 */
export function buildHoldDigest({ workspaceName, count, groups = [], singles = [], rows = [], link, linkIsUrl = false, prefsLink = null, timeZone = 'America/Vancouver' }) {
  const people = groups.filter((g) => g.senderKind !== 'automated');
  const automated = groups.filter((g) => g.senderKind === 'automated');
  const inGroups = groups.reduce((n, g) => n + g.count, 0);
  const inAutomated = automated.reduce((n, g) => n + g.count, 0);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const parts = [];
  parts.push(`<p style="${P}"><strong>${escapeHtml(workspaceName)}</strong> has <strong>${count}</strong> held ${count === 1 ? 'e-mail' : 'e-mails'} waiting for review. Each one needs a decision: add it to a ticket, make a new ticket, or discard it.</p>`);

  for (const g of people) {
    const own = g.ids.map((id) => byId.get(id)).filter(Boolean);
    const why = reasonWords(commonReason(own.length ? own : (g.reasons || []).map((reason) => ({ reason }))));
    const name = g.fromName || g.device || g.sender;
    parts.push(`<p style="${P}margin-bottom:4px;"><strong>${escapeHtml(name)}</strong>: ${mails(g.count)}, ${escapeHtml(formatSpan(g.firstAt, g.lastAt, timeZone))}<br><span style="${MUTED}">${escapeHtml(g.sender)} · Held because: ${escapeHtml(why)}.</span></p>`);
    const items = own.slice(0, SUBJECTS_SHOWN).map((r) => {
      const other = r.reason && reasonWords(r.reason) !== why ? ` · ${escapeHtml(reasonWords(r.reason))}` : '';
      return `<li style="${LI}">${escapeHtml(r.subject || '(no subject)')} <span style="${MUTED}">· ${escapeHtml(formatWhen(r.receivedAt, timeZone))}${other}</span></li>`;
    });
    if (own.length > SUBJECTS_SHOWN) items.push(`<li style="${LI}${MUTED}">and ${own.length - SUBJECTS_SHOWN} more</li>`);
    if (items.length) parts.push(`<ul style="margin:0 0 14px 20px;padding:0;">${items.join('')}</ul>`);
  }

  if (automated.length) {
    parts.push(`<p style="${P}">${inAutomated} of them ${inAutomated === 1 ? 'is an alert' : 'are alerts'} from ${automated.length === 1 ? 'one automated sender' : `${automated.length} automated senders`}: more alerts arrived at once than the mailbox opens tickets for, so the extra ones were held. On the review page you can add a sender's alerts to its ticket, or discard them, in one click.</p>`);
    for (const g of automated) {
      const kinds = g.kinds.length;
      parts.push(`<p style="${P}margin-bottom:4px;"><strong>${escapeHtml(g.device)}</strong>: ${g.count} ${g.count === 1 ? 'alert' : 'alerts'}, ${kinds} ${kinds === 1 ? 'kind' : 'kinds'}, ${escapeHtml(formatSpan(g.firstAt, g.lastAt, timeZone))}<br><span style="${MUTED}">${escapeHtml(g.sender)}</span></p>`);
      const items = g.kinds.slice(0, KINDS_SHOWN).map((k) => {
        const flag = k.attention ? `<span style="${RED}">Needs a look:</span> ` : '';
        const where = k.ticket ? `ticket ${escapeHtml(k.ticket.displayRef)} (${escapeHtml(k.ticket.status)})` : '<strong>no ticket yet</strong>';
        return `<li style="${LI}">${flag}${k.count} × ${escapeHtml(k.label)} <span style="${MUTED}">· ${where} · newest ${escapeHtml(formatWhen(k.newestAt, timeZone))}</span></li>`;
      });
      if (kinds > KINDS_SHOWN) items.push(`<li style="${LI}${MUTED}">and ${kinds - KINDS_SHOWN} more kinds</li>`);
      parts.push(`<ul style="margin:0 0 14px 20px;padding:0;">${items.join('')}</ul>`);
    }
  }

  if (singles.length) {
    if (groups.length) parts.push(`<p style="${P}margin-bottom:4px;"><strong>Other held e-mails</strong> (${singles.length})</p>`);
    const items = singles.slice(0, SINGLES_SHOWN).map((r) => {
      const guess = r.bestGuessTicket ? ` · best guess ${escapeHtml(r.bestGuessTicket.displayRef)}` : '';
      const who = r.fromName ? `${r.fromName} (${r.fromEmail || 'unknown sender'})` : (r.fromEmail || 'unknown sender');
      return `<li style="${LI}"><strong>${escapeHtml(r.subject || '(no subject)')}</strong> <span style="${MUTED}">· ${escapeHtml(who)} · ${escapeHtml(reasonWords(r.reason))}${guess} · ${escapeHtml(formatWhen(r.receivedAt, timeZone))}</span></li>`;
    });
    if (singles.length > SINGLES_SHOWN) items.push(`<li style="${LI}${MUTED}">and ${singles.length - SINGLES_SHOWN} more</li>`);
    parts.push(`<ul style="margin:0 0 14px 20px;padding:0;">${items.join('')}</ul>`);
  }
  const shown = inGroups + singles.length;
  if (count > shown) parts.push(`<p style="${P}${MUTED}">${count - shown} more are not listed here.</p>`);
  // A button-style link (solid cell colour, never a gradient: Outlook drops those).
  parts.push(linkIsUrl
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 14px;"><tr><td bgcolor="#1d4ed8" style="background-color:#1d4ed8;border-radius:8px;"><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;font-family:'Segoe UI',Arial,sans-serif;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">Open Mail review</a></td></tr></table>`
    : `<p style="${P}">Review them at ${escapeHtml(link)}.</p>`);
  // QA 11-12 #1: each person can leave this list without asking an admin.
  parts.push(prefsLink
    ? `<p style="${FONT}font-size:12px;line-height:18px;${MUTED}margin:0 0 12px;">You get this because you are an admin of ${escapeHtml(workspaceName || 'this workspace')}. To stop it for yourself, open <a href="${escapeHtml(prefsLink)}" style="color:#1d4ed8;">Mail &amp; alerts</a> and switch off <strong>Held e-mail digest</strong>.</p>`
    : `<p style="${FONT}font-size:12px;line-height:18px;${MUTED}margin:0 0 12px;">To stop this e-mail for yourself: Mail &amp; alerts, Held e-mail digest.</p>`);

  // The subject says what is waiting, and for whom. Alerts are named only when there are some.
  const where = workspaceName ? ` in ${workspaceName}` : '';
  const alerts = inAutomated ? ` (${inAutomated} ${inAutomated === 1 ? 'is an alert' : 'are alerts'} from ${automated.length === 1 ? automated[0].device : `${automated.length} automated senders`})` : '';
  const subject = `Ticket Pulse: ${count} held ${count === 1 ? 'e-mail' : 'e-mails'} waiting for review${where}${alerts}`;
  return { subject, html: parts.join('\n') };
}

export { rehydrateEmail, presentHeld, SYSTEM_ACTOR as HOLD_SYSTEM_ACTOR };
export default new MailboxHoldService();
