import prisma from './prisma.js';
import { isValidEmailAddress } from '../utils/emailAddress.js';
import { fsOnlyAssigneeEmail } from '../utils/fsOnlyAssignee.js';
import { isHelpdeskMailbox } from '../utils/mailboxProfile.js';
import { freshserviceTicketNumbers } from '../utils/freshserviceRefs.js';
import { stripQuotedHtml, stripQuotedText } from '../utils/replyQuoteStripper.js';
import { capFullBody, detectInlineAnswers, inlineAnswersHtml, inlineAnswersText } from '../utils/inlineAnswers.js';
import logger from '../utils/logger.js';
import graphMailClient from '../integrations/graphMailClient.js';
import ticketService from './ticketService.js';
import statusService from './statusService.js';
import ticketActivityRepository from './ticketActivityRepository.js';
import mirrorService from './mirrorService.js';
import { TICKET_ORIGIN, TICKET_SOURCE, ticketDisplayRef } from '../utils/ticketOrigin.js';
import { sseManager } from '../routes/sse.routes.js';
import agentIntake from './agentIntakeService.js';
import { PARSER_VERSION, htmlToText, textToHtml } from '../utils/forwardedMailParser.js';
import { decodeEntities } from '../utils/htmlText.js';
import { looksLikeHelpdeskAck } from '../utils/helpdeskAck.js';
import { looksLikeLoopMail } from '../utils/loopMail.js';
import { fsConversationEntryId } from '../utils/fsEntryId.js';
import { freshserviceWillIngest } from './fsHelpdeskAddressService.js';
import { judgeMeetingMail } from '../utils/meetingInvite.js';
import { longNumbersDiffer, maskCounters } from '../utils/subjectIdentity.js';
import { ticketEndedAt } from '../utils/ticketEndedAt.js';
import {
  automaticMailReason, distinctReference, mailReferenceSet, pickSameInvoiceTicket, referenceBodyHead, referencesInText,
  sameInvoiceThreadVerdict, senderAuthentication, threadingIds,
} from '../utils/mailReferences.js';
import { looksAutomated } from './ticketGrouping/rules.js';
import { DEFAULT_MESSAGE_ID_DOMAIN } from './emailThreadingService.js';
import { ValidationError } from '../utils/errors.js';
import { wasRecentlySent } from '../utils/recentSentMessageIds.js';
import { intakeMailboxRecord } from './intakeMailboxService.js';
import { fsGate, isFreshServiceOff } from './fsModeService.js';
import {
  CONVERSATION_ACTOR, conversationIdOf, mailParticipants, mailThreadPayload, outsidePeople, sharedParticipants, threadCandidates,
  ticketCustomers, ticketsInConversation, ticketsOfFiledParents,
} from './mailConversationService.js';
import { isDistinctiveSubject, normalizeThreadSubject } from '../utils/threadSubject.js';

/**
 * Same-sender rule (rung 4) guard, 18 Dec 2026: the mail looks like a reply (reply headers, a
 * RE:/FW: subject, a ticket mention near the top), or its subject is the ticket's own. Exported
 * for tests.
 */
export function looksLikeSameConversation(email, ticket) {
  const reply = agentIntake.looksLikeReply(email);
  if (reply.isReply) return true;
  const mine = normalizeThreadSubject(email?.subject || '');
  return Boolean(mine) && mine === normalizeThreadSubject(ticket?.subject || '');
}
import { displaySizeOf, vmlShapeSizes } from './inlinePictureSize.js';

/**
 * Intake kinds the conversation rung may file (mail thread gaps, Dec 2026):
 * everything that would be held, and an agent's copied reply that would
 * otherwise open a second ticket. Never a forward, never a new conversation.
 */
export const CONVERSATION_KINDS = Object.freeze(['external_reply_unknown', 'agent_no_requester', 'ambiguous_sender', 'agent_cc']);
// Held reasons that get ranked ticket candidates (subject peeled + people in common + recency).
export const THREAD_CANDIDATE_REASONS = Object.freeze(['unknown_reference', 'ambiguous_sender', 'agent_reply_no_requester']);
// Held mail a poll batch may release by cascade, in all (the rest waits for a person or the next filing).
export const RELEASE_CAP_PER_FLUSH = 10;

/**
 * Replies sent from a team mailbox in Outlook (28 Nov 2026). A person answers a
 * ticket's mail AS the team mailbox (Send As) with the mailbox on Cc: the copy
 * comes back From the mailbox itself. Unless it is provably Ticket Pulse's own
 * send, a copy that threads onto a ticket by a strict reference is filed there as
 * the team's public reply. Per workspace, on unless switched off; off = the
 * behaviour before (skipped as `self_send`).
 */
export const SELF_SEND_FILING_SETTING = 'self_send_reply_filing';
export const selfSendFilingKey = (workspaceId) => `${SELF_SEND_FILING_SETTING}_ws${Number(workspaceId)}`;

/** Is the switch on for this workspace? Unset = on. A failed read = on (the proof check still runs). */
export async function selfSendReplyFilingEnabled(workspaceId) {
  try {
    const { default: settingsRepository } = await import('./settingsRepository.js');
    const raw = await settingsRepository.get(selfSendFilingKey(workspaceId));
    if (raw === null || raw === undefined || raw === '') return true;
    return !['false', 'off', '0', 'no'].includes(String(raw).trim().toLowerCase());
  } catch {
    return true;
  }
}

export async function setSelfSendReplyFiling(workspaceId, enabled) {
  const { default: settingsRepository } = await import('./settingsRepository.js');
  await settingsRepository.set(selfSendFilingKey(workspaceId), enabled ? 'true' : 'false');
  return enabled === true;
}

/**
 * Repeat invoice reminders (2 Dec 2026), per workspace:
 *   off     held as possible_follow_up, as before
 *   shadow  still held; the row's decision says whether it would have been added (default)
 *   live    added to its ticket like Mail review's "Add to ticket", with a row filed as attached
 */
export const SAME_INVOICE_ATTACH_MODES = Object.freeze(['off', 'shadow', 'live']);
export const sameInvoiceAttachKey = (workspaceId) => `same_invoice_attach_mode_ws${Number(workspaceId)}`;
export const SAME_INVOICE_ACTOR = Object.freeze({ email: 'auto:same_invoice_thread', name: 'Ticket Pulse (same invoice, same thread)', role: 'system', technicianId: null });

/** Unset = shadow; a failed read or an unknown value = off. */
export async function sameInvoiceAttachMode(workspaceId) {
  try {
    const { default: settingsRepository } = await import('./settingsRepository.js');
    const raw = await settingsRepository.get(sameInvoiceAttachKey(workspaceId));
    if (raw === null || raw === undefined || raw === '') return 'shadow';
    const mode = String(raw).trim().toLowerCase();
    return SAME_INVOICE_ATTACH_MODES.includes(mode) ? mode : 'off';
  } catch {
    return 'off';
  }
}

// A mail's reference numbers, read once per mail object (the burst guard and the follow-up check share them).
const MAIL_REFERENCES = new WeakMap();
function referencesOf(email) {
  if (!email || typeof email !== 'object') return mailReferenceSet(email);
  let refs = MAIL_REFERENCES.get(email);
  if (!refs) {
    refs = mailReferenceSet(email);
    MAIL_REFERENCES.set(email, refs);
  }
  return refs;
}

/**
 * The team mailbox as the author of its own reply: its display name (the
 * connection's, else the name Outlook put on From), else its address.
 */
export function mailboxAuthor(connection, email = null) {
  const base = String(connection?.address || '').trim().toLowerCase();
  const from = String(email?.from || '').trim().toLowerCase();
  const fromName = String(email?.fromName || '').trim();
  // Another of our mailboxes (Mail review adding a skipped mail it sent): that mailbox is the author.
  if (from && base && from !== base && !ownAddresses(connection).includes(from)) return { name: fromName || from, email: from, address: from };
  const address = from || base;
  const name = String(connection?.displayName || '').trim() || fromName || address;
  return { name, email: address, address };
}

/** createTicket's `intakeMailbox` option for mail on this connection (QA 11-24 item 11). */
function intakeMailboxOption(connection) {
  const record = intakeMailboxRecord(connection);
  return record ? { intakeMailbox: record } : {};
}

/**
 * A forward that Live invoice matching may hold (24 Nov 2026): NEW mail (intake
 * kind `fresh`) from someone who is not an agent of the workspace, whose
 * subject starts with FW:/Fwd: (after an optional [tag]). An agent's parsed
 * forward (kind `forward`) is never held for a match: it keeps today's path.
 * A partner team's forward (kind `forward`, rule `partner_forward`, DS hand-over
 * follow-ups) is mail from outside the team like a fresh one, so it can be held.
 */
export function isForwardMail(email, intake, agent = null) {
  if (agent) return false;
  if (intake?.kind === 'forward' && (intake.partner || intake.decision?.rule === 'partner_forward')) return true;
  if (intake?.kind !== 'fresh') return false;
  return /^\s*(?:\[[^\]]{0,40}\]\s*)?(?:fw|fwd)\s*:/i.test(String(email?.subject || ''));
}

// In-memory memory of messages handed to the hold queue (RL-4) so the delta
// poller does not re-fetch them every catch-up round; bounded, process-local
// (the hold service itself is idempotent on connection + Message-ID).
const HELD_CACHE_MAX = 5000;

const TICK_MS = Number(process.env.MAILBOX_INGEST_TICK_MS || 30 * 1000);
const FIRST_LOOKBACK_MS = 15 * 60 * 1000; // fresh connections look back 15 minutes
// Burst hold (9 Nov 2026): look-alike mail only. Nine "Corporate Traveller
// Invoice: CAFS-I#### | <traveller>" mails to AP in one cycle were held by the
// old flat 3-per-sender cap. Now: at most 3 new tickets per sender for one
// normalised subject (a repeating alert), and 25 per sender for anything else.
export const MAX_SAME_SUBJECT_CREATES_PER_CYCLE = 3;
export const MAX_CREATES_PER_SENDER_PER_CYCLE = 25;
// 11 Nov 2026: a long number in the subject is an identity, so invoices that differ
// only by number are no longer look-alikes. The same words with DIFFERENT long
// numbers still stop at 10 per sender per cycle: an alert storm that stamps every
// mail with its own incident id is held from the 11th, not the 26th.
export const MAX_SAME_SHAPE_CREATES_PER_CYCLE = 10;
// Cc carried from a mail onto a NEW ticket (QA 11-09 #8): a side mailbox kept the
// whole Cc line; an invite to 400 people would have Cc'd them all on every update.
export const MAX_CARRIED_CC = 10; // the Cc editor's own limit, so a carried list stays editable
const INBOX_PAGE = 25;
const INBOX_BACKLOG = 250;
// A description longer than the ticket schema stores (100,000) used to fail the whole message.
const DESCRIPTION_KEEP = 90000;
const OLD_CLOSED_DAYS = 14;

// When a ticket ended (closed or resolved): utils/ticketEndedAt.js, shared with
// the reply facts (replyFacts.js closedMinutes).
export { ticketEndedAt };

export function endedLongAgo(ticket, now = Date.now()) {
  const ended = ticketEndedAt(ticket);
  return Boolean(ended) && now - new Date(ended).getTime() > OLD_CLOSED_DAYS * 86400000;
}

/**
 * "FreshService receives this mail itself, so Ticket Pulse skips it" — never
 * when the workspace's FreshService is Off (Ticket Pulse is the only system of
 * record: skipping would lose the mail), and never for an adopted ticket (the
 * mail is its; FreshService only holds the old ticket).
 */
async function fsTakesThisMail(workspaceId, email, ticket = null) {
  if (ticket?.mirrorState === 'adopted') return false;
  if (await isFreshServiceOff(workspaceId)) return false;
  return freshserviceWillIngest(workspaceId, email);
}
// Pictures pasted into a mail body. Smaller ones are signature logos and tracking dots.
const INLINE_MIN_BYTES = 8 * 1024;
const INLINE_MAX = 12;
// 8 Dec 2026 (Vahid, TP-15783): signature logos were dropped with the tracking dots, leaving a
// hole in every BGC signature. A small picture now stays where it was, at the writer's size,
// embedded in the HTML (data:, marked data-tp-logo); only real tracking dots are dropped.
const LOGO_MAX = 4;
const LOGO_BUDGET_BYTES = 40 * 1024;
const TRACKING_DOT_BYTES = 400;
const LOGO_TYPES = /^image\/(png|jpe?g|gif|webp|bmp)$/i;

/** A 1x1 (or a few pixels) image, or a few hundred bytes: a tracking dot, not a logo. */
export function isTrackingDot(tag, sizeBytes) {
  if ((sizeBytes || 0) < TRACKING_DOT_BYTES) return true;
  const w = Number((String(tag).match(/\bwidth\s*=\s*["']?(\d+)/i) || [])[1]);
  const h = Number((String(tag).match(/\bheight\s*=\s*["']?(\d+)/i) || [])[1]);
  return (Number.isFinite(w) && w > 0 && w <= 3) || (Number.isFinite(h) && h > 0 && h <= 3);
}
// The opening message's plain text on its conversation entry (the HTML is what people read).
const ORIGINAL_TEXT_KEEP = 20000;
const HOUR_MS = 60 * 60 * 1000;

// Every skip is counted (23 Sep 2026): a week of silently dropped replies on
// #242611 was invisible because a skip wrote nothing anywhere. In-memory,
// per workspace, 24-hour window — the mailbox card reads it.
const INGEST_SKIPS = new Map(); // workspaceId -> Array<{ at, reason }>
const SKIP_WINDOW_MS = 24 * 60 * 60 * 1000;
export function recordIngestSkip(workspaceId, reason) {
  const key = Number(workspaceId) || 0;
  const list = (INGEST_SKIPS.get(key) || []).filter((s) => Date.now() - s.at < SKIP_WINDOW_MS);
  list.push({ at: Date.now(), reason: String(reason || 'unknown') });
  INGEST_SKIPS.set(key, list.slice(-500));
}
export function ingestSkipCounts(workspaceId) {
  const list = (INGEST_SKIPS.get(Number(workspaceId) || 0) || []).filter((s) => Date.now() - s.at < SKIP_WINDOW_MS);
  const counts = {};
  for (const s of list) counts[s.reason] = (counts[s.reason] || 0) + 1;
  return { total: list.length, byReason: counts, windowHours: 24 };
}

/**
 * Subject as a matching key: reply/forward prefixes, our ticket tokens and
 * whitespace gone, lowercase. "RE: Approved with condition: X [#242611]" and
 * "X" compare equal only on X, which is the point.
 */
export function normalizeSubjectForMatch(subject) {
  return String(subject || '')
    .replace(/^\s*(?:(?:re|fw|fwd|aw|wg|tr|rv|sv|vs|enc)\s*(?:\[\d+\])?\s*:\s*)+/i, '')
    .replace(/\bticket\s*#?\d+\b/gi, ' ')
    .replace(/\[?#\d{4,}\]?/g, ' ')
    .replace(/\bTP-\d{3,}\b/gi, ' ')
    .replace(/\[\s*\]/g, ' ')
    .replace(/^\s*(?:approved(?: with condition)?|rejected|approval (?:requested|forwarded|escalated)|clarification (?:requested|needed))\s*:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}
/**
 * Burst key for a subject (9 Nov 2026): lowercase, leading Re:/Fw:/Fwd: gone,
 * short runs of digits one '#', whitespace collapsed. "BGC-EDM-HV2 - Error:
 * Volume transfer has failed for BGC-EDM-FILE1" repeats on the same key;
 * invoices for different travellers do not.
 * 11 Nov 2026: a long number (six or more digits, standing on its own) is an
 * identity and stays in the key, so five invoices that differ only by invoice
 * number are five different mails. "70 Days", "Drive 12", FILE1, dates and
 * current time stamps are still masked (utils/subjectIdentity.js). A storm
 * whose every subject carries its own long id is caught by the per-sender
 * total cap instead.
 */
export function burstSubjectKey(subject, { now = Date.now() } = {}) {
  const s = String(subject || '')
    .toLowerCase()
    .replace(/^\s*(?:(?:re|fw|fwd)\s*:\s*)+/i, '');
  return maskCounters(s, { now })
    .replace(/\s+/g, ' ')
    .trim();
}

/** The subject's words alone: every digit run masked, long numbers too. */
export function burstShapeKey(subject) {
  return burstSubjectKey(subject).replace(/\d+/g, '#');
}

/**
 * The counters a new ticket from this mail counts against, in the per-cycle Map:
 * the sender, the sender + look-alike subject, and (only when the subject carries
 * a long number) the sender + the subject's words.
 */
export function senderBurstKeys(email) {
  const senderKey = String(email?.from || '').toLowerCase();
  const subject = burstSubjectKey(email?.subject);
  const shape = burstShapeKey(email?.subject);
  return {
    senderKey,
    subjectKey: `${senderKey}\u0000${subject}`,
    shapeKey: shape === subject ? null : `${senderKey}\u0000shape\u0000${shape}`,
  };
}

/** Workflow mail sent through SendGrid comes back as `<x-message-id@geopod-ismtpd-N>`: the local parts of the refs. */
export function referenceLocalParts(refs) {
  return [...new Set((refs || [])
    .map((r) => String(r || '').replace(/^<|>$/g, '').split('@')[0].trim())
    .filter((p) => p.length >= 10))];
}

// Poller demotion (MB-2d): a mailbox with a live Graph subscription gets its
// mail pushed within seconds, so the poller only runs as a delta/catch-up
// reconciliation every 5 min by default (clamped 1–15 min). Connections
// without a subscription keep their own pollIntervalSec cadence.
export const CATCHUP_INTERVAL_MS = Math.min(
  15 * 60 * 1000,
  Math.max(60 * 1000, Number(process.env.MAILBOX_CATCHUP_INTERVAL_MS) || 5 * 60 * 1000),
);

/**
 * True when the connection's Graph subscription is live: an id, status
 * 'active' and an expiry still in the future. Anything else (renewing,
 * error, expired, never created) means the poller is the only inbound lane.
 */
export function hasActiveSubscription(connection, now = Date.now()) {
  if (!connection?.subscriptionId || connection.notificationStatus !== 'active') return false;
  const expires = connection.subscriptionExpiresAt ? new Date(connection.subscriptionExpiresAt).getTime() : 0;
  return Number.isFinite(expires) && expires > now;
}

/** Poll cadence for a connection: catch-up interval when webhooks are live, else its own. */
export function effectivePollIntervalMs(connection, now = Date.now()) {
  if (hasActiveSubscription(connection, now)) return CATCHUP_INTERVAL_MS;
  return Math.max(15, Number(connection?.pollIntervalSec) || 60) * 1000;
}

const SYSTEM_ACTOR = { email: 'mailbox@ticketpulse.internal', name: 'Ticket Pulse Mail', role: 'system', technicianId: null };

// The loop check lives in utils/loopMail.js (the intake decision table uses it too).
export { looksLikeLoopMail };

// The Message-IDs Ticket Pulse mints: `<tp-<epoch>-<random>@…>` (Graph sendMail) and
// `<tp-<ticketId>-<base36>.<hex>@…>` (SendGrid lane). Group 1 is the domain.
const OWN_MESSAGE_ID = /^<?tp-(?:\d+|x)-[a-z0-9.]+@([^@\s<>]+?)>?$/i;

/** The domains our minted Message-IDs use: each of our addresses' domains, plus the app's default. */
export function ownMessageIdDomains(own = []) {
  const domains = new Set([DEFAULT_MESSAGE_ID_DOMAIN]);
  for (const raw of Array.isArray(own) ? own : []) {
    const address = String(raw || '').trim().toLowerCase();
    const at = address.lastIndexOf('@');
    if (at > 0 && at < address.length - 1) domains.add(address.slice(at + 1));
  }
  return domains;
}

/**
 * Ticket Pulse's mark on a mail it sent (24 Nov 2026 mail loop), or null:
 *   'header'      — an `X-Ticket-Pulse-*` header (graphMailClient maps it to `ticketPulseMail`);
 *   'message_id'  — a Message-ID in the shape we mint, on one of OUR domains
 *                   (`<tp-…@vendor.example>` is somebody else's).
 */
export function ownMark(email, own = []) {
  if (String(email?.ticketPulseMail || '').trim()) return 'header';
  const m = OWN_MESSAGE_ID.exec(String(email?.internetMessageId || '').trim());
  return m && ownMessageIdDomains(own).has(m[1].toLowerCase()) ? 'message_id' : null;
}

/**
 * Proof that a mail is ours without asking the database, or null. Our mark
 * counts From anyone; `Auto-Submitted: auto-generated` only From one of our
 * own addresses (from anyone else it is the loop check's business).
 * Mail From one of our mailboxes WITHOUT proof is not ours: with Exchange
 * "Send As" on a shared mailbox, a clerk replying from it looks exactly like
 * the mailbox (Sender == From), and that reply, or approval answer, must work.
 */
export function ownMailProof(email, own = []) {
  const mark = ownMark(email, own);
  if (mark) return mark;
  const from = String(email?.from || '').trim().toLowerCase();
  if (!from || !isOwnAddress(from, own)) return null;
  return String(email?.autoSubmitted || '').trim().toLowerCase().startsWith('auto-generated') ? 'auto_submitted' : null;
}

/**
 * Who a new ticket from this mail would be filed for (the same picks
 * createTicketFromEmail makes): an agent's forward → the quoted From; an
 * agent's copied mail → its requester; otherwise the sender (or a forced one).
 */
export function intendedRequester(email, intake = null) {
  const pick = intake?.kind === 'forward' ? intake?.original?.email
    : intake?.kind === 'agent_cc' ? intake?.requester?.email
      : (intake?.forcedRequester || email?.from);
  return String(pick || '').trim().toLowerCase() || null;
}

/** Extract candidate Message-IDs from In-Reply-To/References headers. */
export function referencedMessageIds(email) {
  const raw = `${email.inReplyTo || ''} ${email.references || ''}`;
  return [...raw.matchAll(/<[^<>\s]+>/g)].map((m) => m[0]);
}

/**
 * Normalized To/Cc for an ingested Graph email (QA 08-05 #3 — Cc visibility).
 * Returns {to_emails, cc_emails} — the SAME rawPayload key shape FreshService
 * conversations use, so one UI path renders recipients for every origin — or
 * null when the message carries neither.
 */
export function emailRecipients(email) {
  const norm = (list) => [...new Set(
    (Array.isArray(list) ? list : [])
      .map((s) => String(s || '').trim().toLowerCase())
      .filter((s) => s.includes('@')),
  )];
  const to = norm(email?.to);
  const cc = norm(email?.cc);
  if (!to.length && !cc.length) return null;
  return { to_emails: to, cc_emails: cc };
}

/** Split a recipient header value / list item into bare lowercase addresses. */
function extractAddresses(raw) {
  if (raw === null || raw === undefined) return [];
  const parts = Array.isArray(raw) ? raw : String(raw).split(/[,;]/);
  const out = [];
  for (const part of parts) {
    const s = String(part || '').trim();
    if (!s) continue;
    const angle = s.match(/<([^<>]+)>/);
    const address = (angle ? angle[1] : s).trim().toLowerCase();
    if (address.includes('@')) out.push(address);
  }
  return out;
}

// `+tp<n>` = TP-born native number; `+fs<n>` = FreshService ticket number (replies Ticket Pulse
// sent on an FS-born ticket, 17 Sep 2026). Same mailbox-anchoring rules for both.
const PLUS_TAG_RE = /^([^@\s<>+]+)\+(tp|fs)(\d+)@([^@\s<>]+)$/i;

/**
 * Plus-address reply token (MB-1c, ingest rung 1.5). Outbound Graph sends
 * carry `Reply-To: <mailboxLocal>+tp<n>@<domain>`; Exchange Online delivers
 * plus addresses to the base mailbox, so the tag comes back on the reply's
 * To (or Cc / Delivered-To / X-Original-To after a relay hop).
 *
 * Rules: every candidate recipient is normalized to a bare lowercase address;
 * only `<local>+tp<digits>@<domain>` shapes count; when the connection's
 * mailbox address is known the base `<local>@<domain>` MUST equal it (a tag
 * on some other mailbox's address is not ours); returns distinct native TP
 * numbers in encounter order (To before Cc before envelope headers).
 */
export function plusAddressTicketNumbers(email, mailboxAddress = null, kind = 'tp') {
  const base = String(mailboxAddress || '').trim().toLowerCase();
  const wanted = String(kind || 'tp').toLowerCase();
  const candidates = [
    ...extractAddresses(email?.to),
    ...extractAddresses(email?.cc),
    ...extractAddresses(email?.deliveredTo),
    ...extractAddresses(email?.xOriginalTo),
  ];
  const numbers = [];
  for (const address of candidates) {
    const m = address.match(PLUS_TAG_RE);
    if (!m) continue;
    if (m[2].toLowerCase() !== wanted) continue;
    if (base && `${m[1]}@${m[4]}`.toLowerCase() !== base) continue;
    const n = Number(m[3]);
    if (Number.isInteger(n) && n > 0 && !numbers.includes(n)) numbers.push(n);
  }
  return numbers;
}

/** `<mailbox>+fs<n>@` tags — FreshService ticket numbers of replies Ticket Pulse sent on FS-born tickets. */
export function plusAddressFsTicketNumbers(email, mailboxAddress = null) {
  return plusAddressTicketNumbers(email, mailboxAddress, 'fs');
}

// Mirrors ticketService's emailListSchema (`.max(10)`) — the "Also for" cap
// the manual Cc editor enforces; inbound merges never exceed it.
export const MAX_CC_EMAILS = 10;
// QA 12-17 Q-B: the same check ticketService's schemas use, so an address
// accepted here is never refused by the ticket write that follows.
const EMAIL_SHAPE = { test: (address) => isValidEmailAddress(address) };

/** The mailbox's own address, then its also-known-as addresses (connection.aliases), lowercase. */
export function ownAddresses(connection) {
  const list = [connection?.address, ...(Array.isArray(connection?.aliases) ? connection.aliases : [])];
  return [...new Set(list.map((a) => String(a || '').trim().toLowerCase()).filter((a) => a.includes('@')))];
}

/** Is `address` one of these mailbox addresses (or a `+tag` variant)? For callers holding the list already. */
export function isOwnMailboxIn(address, bases) {
  return isOwnAddress(address, bases);
}

/** Is `address` one of these mailbox addresses, or a `+tag` variant of one? `bases`: an address or a list. */
function isOwnAddress(address, bases) {
  const a = String(address || '').trim().toLowerCase();
  if (!a) return false;
  const m = a.match(/^([^@+]+)\+[^@]*@(.+)$/);
  return (Array.isArray(bases) ? bases : [bases]).some((raw) => {
    const base = String(raw || '').trim().toLowerCase();
    if (!base) return false;
    if (a === base) return true;
    const [baseLocal, baseDomain] = base.split('@');
    return Boolean(m) && m[1] === baseLocal && m[2] === baseDomain;
  });
}

/**
 * Inbound Cc merge (MB-1d), pure part. Unions the reply's Cc — and To other
 * than the mailbox itself — into the ticket's existing ccEmails. Same
 * normalization as the manual editor (trim, lowercase, dedupe, ≤10):
 * existing entries keep their order and are never removed; the mailbox
 * address (and any `mailbox+tag@` variant), every `exclude` address
 * (requester, known agents), malformed addresses and duplicates are
 * skipped; new entries append until the cap. Returns the previous/next
 * lists plus what was added/dropped so the caller can audit + persist.
 */
export function mergeInboundCc(existing, email, { mailboxAddress = null, exclude = [] } = {}) {
  const previous = [...new Set(
    (Array.isArray(existing) ? existing : []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean),
  )];
  // One address or a list: the mailbox and its also-known-as addresses (11 Nov
  // 2026). A copy to any of them would come straight back into the mailbox.
  const isMailbox = (address) => isOwnAddress(address, mailboxAddress);
  const skip = new Set([
    ...previous,
    ...(Array.isArray(exclude) ? exclude : []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean),
  ]);
  const candidates = [];
  for (const address of [...extractAddresses(email?.to), ...extractAddresses(email?.cc)]) {
    if (!EMAIL_SHAPE.test(address) || skip.has(address) || isMailbox(address) || candidates.includes(address)) continue;
    candidates.push(address);
  }
  const room = Math.max(0, MAX_CC_EMAILS - previous.length);
  const added = candidates.slice(0, room);
  return { previous, next: [...previous, ...added], added, dropped: candidates.slice(room) };
}

/**
 * Email → ticket ingestion for native ticketing.
 *
 * Matching ladder (per inbound message):
 *  1. In-Reply-To / References ↔ stored thread-entry emailMessageIds
 *  1b/1c ↔ notification_deliveries (exact ids; then a ref's local part =
 *     SendGrid's x-message-id → via 'workflow_mail_ref', never reopens)
 *  1.5 `<mailbox>+tp<n>@` plus-address tag on To/Cc/Delivered-To (our Reply-To)
 *  2. "TP-1042" ticket ref in the subject (TP-born tickets)
 *  3. "#12345" FreshService ref in the subject → SKIPPED here (FreshService
 *     receives the same mail itself; ingesting would duplicate the thread)
 *  4. Sender + recency heuristic against open TP-born tickets — NEVER
 *     evaluated against an agent sender (FW-2): for an agent forward it runs
 *     against the quoted original sender, for an agent Cc reply against the
 *     external recipient, otherwise it is skipped.
 *  0. (after the ladder, Mega 09-01 RL-3) reply evidence + the agent-intake
 *     decision table (agentIntakeService.classifyIntake):
 *       forward / agent_cc / fresh → createTicketFromEmail(intake)
 *       external_reply_unknown     → hold queue (unless newTicketPolicy=create)
 *       agent_no_requester         → hold queue (agent_reply_no_requester)
 *       ambiguous_sender           → hold queue
 *  Every decision is logged with its rule + reason.
 */
class MailboxIngestService {
  constructor() {
    this._timer = null;
    this._running = false;
    // Connection ids whose next poll must run NOW regardless of cadence
    // (lifecycle `missed`/`subscriptionRemoved`, a failed webhook fetch).
    this._catchUpRequested = new Set();
    this._heldMessageIds = new Set();
  }

  _rememberHeld(internetMessageId) {
    if (!internetMessageId) return;
    if (this._heldMessageIds.size >= HELD_CACHE_MAX) this._heldMessageIds.clear();
    this._heldMessageIds.add(internetMessageId);
  }

  /** Force the next tick to reconcile this connection (delta or inbox fetch). */
  requestCatchUp(connectionId) {
    if (connectionId) this._catchUpRequested.add(Number(connectionId));
  }

  isEnabled() {
    return process.env.MAILBOX_INGEST_ENABLED !== 'false' && graphMailClient.isConfigured();
  }

  start() {
    if (this._timer || !this.isEnabled()) return;
    this._timer = setInterval(() => {
      this.tick().catch((err) => logger.warn(`Mailbox ingest tick failed (non-fatal): ${err.message}`));
    }, TICK_MS);
    this._timer.unref?.();
    logger.info(`Mailbox ingest worker started (tick ${Math.round(TICK_MS / 1000)}s)`);
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  async tick() {
    if (this._running) return { skipped: true };
    this._running = true;
    try {
      const now = Date.now();
      const connections = await prisma.mailboxConnection.findMany({
        where: { isEnabled: true, mode: { in: ['ingest', 'both'] }, workspace: { isActive: true, nativeTicketingEnabled: true } },
      });
      const due = connections.filter((c) => {
        if (this._catchUpRequested.has(c.id)) return true;
        const last = c.lastCheckedAt ? new Date(c.lastCheckedAt).getTime() : 0;
        return now - last >= effectivePollIntervalMs(c, now);
      });
      for (const connection of due) {
        this._catchUpRequested.delete(connection.id);
        await this.pollConnection(connection).catch((err) => {
          logger.warn(`Mailbox poll failed for ${connection.address} (non-fatal): ${err.message}`);
        });
      }
      // Cascades carried over from the last poll (the per-poll cap) run now (review N2).
      if (this._pendingReleases?.length && !this._batchDepth) await this._flushReleases();
      // Held mail whose "Add to ticket" died half-way (a crash, a restart) goes back
      // to the queue after 10 minutes (mail thread gaps review, Dec 2026). Once a minute at most.
      if (!this._lastClaimReset || now - this._lastClaimReset >= 60 * 1000) {
        this._lastClaimReset = now;
        await import('./mailboxHoldService.js')
          .then(({ default: holdService }) => (typeof holdService?.resetStaleClaims === 'function' ? holdService.resetStaleClaims() : null))
          .catch(() => null);
      }
      return { polled: due.length };
    } finally {
      this._running = false;
    }
  }

  /**
   * One reconciliation pass. With a delta cursor (MB-2: bootstrapped by the
   * subscription manager) the pass is a cheap delta round — ids only, then
   * fetch-by-id for anything not already ingested. Without one it is the
   * original "inbox since lastMessageAt" fetch. Both feed the same per-message
   * pipeline (ingestSingleMessage) the webhook worker uses.
   */
  async pollConnection(connection) {
    if (connection.deltaLink) {
      try {
        return await this._pollDelta(connection);
      } catch (err) {
        if (!err?.deltaReset) throw err;
        // Token expired/invalid: drop it, fall back to the inbox fetch for this
        // pass; the subscription manager bootstraps a fresh cursor on its tick.
        logger.warn(`Mailbox ${connection.address}: delta cursor rejected by Graph — resetting to inbox fetch`);
        await prisma.mailboxConnection.update({
          where: { id: connection.id }, data: { deltaLink: null },
        }).catch(() => {});
        connection = { ...connection, deltaLink: null };
      }
    }
    return this._pollInbox(connection);
  }

  async _pollInbox(connection) {
    const since = connection.lastMessageAt
      ? new Date(connection.lastMessageAt)
      : new Date(Date.now() - FIRST_LOOKBACK_MS);

    let emails;
    try {
      emails = await graphMailClient.getInboxMessagesForIngest(connection.address, since, INBOX_PAGE);
      // A full page means there may be more: the cursor moves to the newest message after this
      // batch, so anything older that was not fetched would never be read (12 Oct 2026).
      if (Array.isArray(emails) && emails.length >= INBOX_PAGE) {
        emails = await graphMailClient.getInboxMessagesForIngest(connection.address, since, INBOX_BACKLOG);
        if (emails.length >= INBOX_BACKLOG) logger.warn(`Mailbox ${connection.address}: ${emails.length} messages waiting since ${since.toISOString()} — more than one pass can read; the next pass continues`);
      }
      emails = [...(emails || [])].sort((a, b) => (a.receivedAt?.getTime?.() || 0) - (b.receivedAt?.getTime?.() || 0));
    } catch (err) {
      await this._recordPollError(connection, err);
      throw err;
    }

    const { results, latest } = await this._ingestBatch(connection, emails, since);

    await prisma.mailboxConnection.update({
      where: { id: connection.id },
      data: { lastCheckedAt: new Date(), lastMessageAt: latest, lastError: null, lastErrorAt: null },
    }).catch(() => {});

    if (emails.length > 0) {
      logger.info(`Mailbox ${connection.address}: ${emails.length} message(s) → ${results.matchedReplies} replies, ${results.created} new tickets, ${results.skipped} skipped`);
    }
    return results;
  }

  async _pollDelta(connection) {
    let round;
    try {
      round = await graphMailClient.getInboxDeltaChanges(connection.address, connection.deltaLink);
    } catch (err) {
      if (!err?.deltaReset) await this._recordPollError(connection, err);
      throw err;
    }

    // Delta is collection-level: it also reports read/unread flips and
    // removals for old mail. Skip removals and anything already ingested
    // BEFORE spending a Graph GET on it.
    const emails = [];
    for (const item of round.items) {
      if (item.removed || !item.id) continue;
      if (item.internetMessageId && await this._alreadyIngested(connection, item.internetMessageId)) continue;
      try {
        const email = await graphMailClient.getMessageForIngest(connection.address, item.id);
        if (email) emails.push(email);
      } catch (err) {
        logger.warn(`Mailbox ${connection.address}: delta fetch-by-id failed for ${item.id} (non-fatal): ${err.message}`);
      }
    }
    emails.sort((a, b) => (a.receivedAt?.getTime() || 0) - (b.receivedAt?.getTime() || 0));

    const since = connection.lastMessageAt ? new Date(connection.lastMessageAt) : new Date(0);
    const { results, latest } = await this._ingestBatch(connection, emails, since);

    await prisma.mailboxConnection.update({
      where: { id: connection.id },
      data: {
        lastCheckedAt: new Date(),
        lastMessageAt: latest,
        lastError: null,
        lastErrorAt: null,
        ...(round.deltaLink ? { deltaLink: round.deltaLink } : {}),
      },
    }).catch(() => {});

    if (emails.length > 0) {
      logger.info(`Mailbox ${connection.address} (delta): ${emails.length} message(s) → ${results.matchedReplies} replies, ${results.created} new tickets, ${results.skipped} skipped`);
    }
    return { ...results, delta: true, changes: round.items.length };
  }

  async _ingestBatch(connection, emails, since) {
    const senderCreates = new Map();
    let latest = since;
    // 2 Dec 2026: the earliest message we could neither file nor hold. The cursor stops
    // just before it so the next pass tries again (accounting lost invoices on 12 Nov).
    let firstUnkept = null;
    const results = { matchedReplies: 0, created: 0, held: 0, skipped: 0 };
    // Cascades wait until this batch is done (and are capped), so the poll itself stays quick.
    this._batchDepth = (this._batchDepth || 0) + 1;
    try {
      await this._ingestEach(connection, emails, senderCreates, results, (email) => {
        if (email.receivedAt > latest) latest = email.receivedAt;
      }, (at) => {
        if (at && (!firstUnkept || at < firstUnkept)) firstUnkept = at;
      });
    } finally {
      this._batchDepth -= 1;
    }
    if (!this._batchDepth) await this._flushReleases();
    if (firstUnkept) {
      const back = new Date(new Date(firstUnkept).getTime() - 1);
      if (back < latest) latest = back > since ? back : since;
      logger.warn(`Mailbox ${connection.address}: a message from ${new Date(firstUnkept).toISOString()} could not be filed or held — the next pass reads again from there`);
    }
    return { results, latest };
  }

  async _ingestEach(connection, emails, senderCreates, results, seen, unkept) {
    for (const email of emails) {
      seen(email);
      try {
        const outcome = await this.ingestSingleMessage(connection, email, senderCreates);
        if (outcome === 'reply') results.matchedReplies += 1;
        else if (outcome === 'created') results.created += 1;
        else if (outcome === 'held') results.held += 1;
        else results.skipped += 1;
      } catch (err) {
        logger.warn(`Mailbox ingest failed for message ${email.id} (${connection.address}): ${err.message}`);
        // Every mailbox, not only help desks (2 Dec 2026): the cursor moves on after this
        // batch, so a failure here lost the mail for good in Accounting.
        const outcome = await this._holdOrFallback(connection, email, {
          kind: 'ingest_error', decision: { rule: 'ingest_error', details: { error: String(err.message).slice(0, 400) } },
        }, 'ingest_error', new Map()).catch(() => 'skipped');
        if (outcome === 'held' || outcome === 'created') {
          if (outcome === 'held') results.held += 1; else results.created += 1;
        } else {
          results.skipped += 1;
          unkept(email.receivedAt);
        }
      }
    }
  }

  async _recordPollError(connection, err) {
    await prisma.mailboxConnection.update({
      where: { id: connection.id },
      data: { lastCheckedAt: new Date(), lastError: String(err.message).slice(0, 2000), lastErrorAt: new Date() },
    }).catch(() => {});
  }

  /** Dedupe probe shared by the delta lane and the webhook worker. */
  async _alreadyIngested(connection, internetMessageId) {
    if (!internetMessageId) return false;
    if (this._heldMessageIds.has(internetMessageId)) return true;
    const seen = await prisma.ticketThreadEntry.findFirst({
      where: { emailMessageId: internetMessageId, workspaceId: connection.workspaceId },
      select: { id: true },
    });
    if (seen) return true;
    // An answer to an approval question lives in approval_messages, not the
    // ticket thread (27 Oct 2026): without this, a later delta round (a
    // read/unread flip) or the webhook worker read the same reply again and
    // saved it, its ticket note and its relay e-mails twice.
    const answer = await Promise.resolve()
      .then(() => prisma.approvalMessage.findFirst({ where: { emailMessageId: internetMessageId, workspaceId: connection.workspaceId }, select: { id: true } }))
      .catch(() => null);
    return Boolean(answer);
  }

  /** Back-compat alias — the pipeline entry point is ingestSingleMessage. */
  async processEmail(connection, email, senderCreates = new Map()) {
    return this.ingestSingleMessage(connection, email, senderCreates);
  }

  /**
   * THE per-message pipeline (poller, delta lane and webhook worker all end
   * here): loop guards → dedupe by internetMessageId → agent-sender detection
   * (+ forward parse) → matching ladder → reply ingest, or the RL-3 decision
   * table → new ticket / hold. Returns 'reply' | 'created' | 'held' | 'skipped'.
   */
  async ingestSingleMessage(connection, email, senderCreates = new Map()) {
    // The poller and the webhook worker can hold the same message at once:
    // only one of them reads it (27 Oct 2026).
    const key = email?.internetMessageId ? `${connection.id}:${email.internetMessageId}` : null;
    if (!this._inFlight) this._inFlight = new Set();
    if (key && this._inFlight.has(key)) {
      logger.info(`Mailbox ingest: ${email.internetMessageId} is already being read — skipped the second copy`);
      return 'skipped';
    }
    if (key) this._inFlight.add(key);
    let outcome = 'error';
    try {
      outcome = await this._ingestOne(connection, email, senderCreates);
      return outcome;
    } finally {
      if (key) this._inFlight.delete(key);
      this._count(connection, outcome);
      this._invoiceMatchAfterIntake(connection, email, outcome);
    }
  }

  /**
   * Invoice match, Shadow and Live (24 Nov 2026, invoiceMatchService): after intake
   * decided, match the mail and record the result beside it (the thread entry's
   * raw_payload.invoiceMatch, or the held row's decision.invoiceMatch). Nothing
   * else changes. Fire-and-forget after the mail is stored: intake never waits
   * for it and it never throws. Off (the default) costs one cached setting read.
   */
  _invoiceMatchAfterIntake(connection, email, outcome) {
    const id = email?.internetMessageId || '';
    const trace = (id && this._invoiceTrace?.get(id)) || {};
    if (id) this._invoiceTrace?.delete(id);
    if (!['created', 'reply', 'held'].includes(outcome) || !connection?.workspaceId) return null;
    const job = Promise.resolve()
      .then(() => import('./invoiceMatchService.js'))
      .then(({ queueRecordAfterIntake }) => queueRecordAfterIntake(connection, email, outcome, {
        attachmentNames: Array.isArray(trace.attachmentNames) ? trace.attachmentNames : null,
        intakeKind: trace.intakeKind || null,
        liveEligible: trace.liveEligible === true,
      }))
      .catch((err) => { logger.debug(`Invoice match after intake skipped (non-fatal): ${err.message}`); return null; });
    this._lastInvoiceMatchJob = job; // tests await it
    return job;
  }

  /** What intake learned about a mail for its after-intake invoice record (bounded, per Message-ID). */
  _traceInvoice(email, patch) {
    const id = email?.internetMessageId;
    if (!id) return;
    if (!this._invoiceTrace || this._invoiceTrace.size >= 500) this._invoiceTrace = new Map();
    this._invoiceTrace.set(id, { ...(this._invoiceTrace.get(id) || {}), ...patch });
  }

  /**
   * Live invoice matches for a mail intake is deciding on, or null when the
   * workspace is not Live. Inline in intake, so it stays quick: the subject and
   * the file names already in the mail payload, and only when the mail has
   * files the payload does not name, one Graph metadata read capped at 2 s.
   * The names are kept for the after-intake record. Never throws.
   */
  async _invoiceMatchesNow(connection, email) {
    try {
      const service = await import('./invoiceMatchService.js');
      if (await service.getMode(connection.workspaceId) !== 'live') return null;
      const attachmentNames = await service.attachmentNamesFor(connection, email, { timeoutMs: service.LIVE_NAMES_TIMEOUT_MS || 2000 });
      this._traceInvoice(email, { attachmentNames });
      const matches = await service.findInvoiceMatches({
        workspaceId: connection.workspaceId,
        subject: email.subject,
        fromEmail: email.from,
        fromName: email.fromName || null,
        bodyText: email.bodyText || email.bodyPreview || null,
        attachmentNames,
      });
      return { matches, attachmentNames };
    } catch (err) {
      logger.warn(`Mailbox ingest: invoice match failed for "${email?.subject}" (${err.message}) — continuing`);
      return null;
    }
  }

  /** One line an hour per mailbox that saw mail, so a person (or the watch) can read the flow at a glance. */
  _count(connection, outcome) {
    if (!this._hourly) this._hourly = new Map();
    const now = Date.now();
    const row = this._hourly.get(connection.id) || { since: now, read: 0, created: 0, reply: 0, held: 0, skipped: 0, error: 0, approval_reply: 0 };
    row.read += 1;
    row[outcome] = (row[outcome] || 0) + 1;
    this._hourly.set(connection.id, row);
    if (now - row.since >= HOUR_MS) this._flushHourly(connection, now);
  }

  _flushHourly(connection, now = Date.now()) {
    const row = this._hourly?.get(connection.id);
    if (!row || !row.read) return;
    logger.info(`Mailbox ${connection.address}: last hour ${row.read} read, ${row.created} new tickets, ${row.reply + (row.approval_reply || 0)} replies, ${row.held} held, ${row.skipped} skipped, ${row.error} failed`);
    this._hourly.set(connection.id, { since: now, read: 0, created: 0, reply: 0, held: 0, skipped: 0, error: 0, approval_reply: 0 });
  }

  /**
   * The connection with its also-known-as addresses attached (11 Nov 2026).
   * Every path that asks "is this address the mailbox" reads them from here.
   * Never throws; a connection that already carries a list is left alone.
   */
  async _withAliases(connection) {
    if (!connection || Array.isArray(connection.aliases)) return connection;
    const aliases = await import('./mailboxAliasService.js')
      .then(({ getMailboxAliases }) => getMailboxAliases(connection.id))
      .catch(() => []);
    // No aliases: the connection object itself goes on, as before.
    return Array.isArray(aliases) && aliases.length ? { ...connection, aliases } : connection;
  }

  /**
   * Every address of ours (24 Nov 2026): this mailbox and its aliases, plus each
   * connected mailbox in any workspace with its aliases and the global sender
   * (originalRecipientsService.ownMailboxAddresses, cached a minute). When that
   * list cannot be read, this mailbox's own addresses only (today's check), logged.
   */
  async _allOwnAddresses(connection) {
    const mine = ownAddresses(connection);
    try {
      const { ownMailboxAddresses } = await import('./originalRecipientsService.js');
      const all = await ownMailboxAddresses({ staleOk: true });
      return [...new Set([...mine, ...(Array.isArray(all) ? all : [])])];
    } catch (err) {
      logger.warn(`Mailbox ingest: our own-mailbox list could not be read (${err.message}); checking ${connection?.address}'s own addresses and Ticket Pulse's marks only`);
      return mine;
    }
  }

  /**
   * Did we send this very message? Its own Message-ID against what our sends
   * recorded: workflow and reply deliveries (notification_deliveries.message_id,
   * in the workspaces that have a mailbox) and entries written by our own sends
   * (thread entries from Ticket Pulse, never an ingested mail's). Indexed
   * lookups; a database error means "not proven ours". Never throws.
   */
  async _sentByUs(internetMessageId) {
    const raw = String(internetMessageId || '').trim();
    if (!raw) return false;
    const bare = raw.replace(/^<|>$/g, '');
    const ids = [...new Set([raw, `<${bare}>`, bare])];
    try {
      const { ownMailboxWorkspaceIds } = await import('./originalRecipientsService.js');
      const workspaceIds = typeof ownMailboxWorkspaceIds === 'function' ? ownMailboxWorkspaceIds() : [];
      const delivery = await prisma.notificationDelivery.findFirst({
        where: { ...(workspaceIds.length ? { workspaceId: { in: workspaceIds } } : {}), messageId: { in: ids } },
        select: { id: true },
      });
      if (delivery) return true;
      const entry = await prisma.ticketThreadEntry.findFirst({
        where: { emailMessageId: { in: ids }, source: 'ticketpulse_user' },
        select: { id: true },
      });
      if (entry) return true;
      // 28 Nov 2026: SendGrid's API lane puts its own Message-ID on the wire
      // (`<x-message-id…@geopod-ismtpd-N>`), and the delivery row keeps SendGrid's
      // x-message-id as provider_message_id: the same local-part match as rung 1c.
      const locals = referenceLocalParts([raw]);
      if (!locals.length) return false;
      const sendgrid = await prisma.notificationDelivery.findFirst({
        where: { ...(workspaceIds.length ? { workspaceId: { in: workspaceIds } } : {}), providerMessageId: { in: locals } },
        select: { id: true },
      });
      return Boolean(sendgrid);
    } catch (err) {
      logger.debug(`Mailbox ingest: sent-by-us lookup failed (${err.message}); not proven ours`);
      return false;
    }
  }

  /**
   * Our own mail coming back (24 Nov 2026 mail loop): the proof, or null.
   * See ownMailProof; mail From one of our mailboxes is also ours when its own
   * Message-ID is one our sends recorded (a Graph createReply send carries no
   * header and an Exchange Message-ID). A Message-ID this process remembered
   * just before sending counts From anyone: it closes the gap before the
   * delivery row is written.
   */
  async _provenOwnMail(email, own) {
    const proof = ownMailProof(email, own);
    if (proof) return proof;
    if (wasRecentlySent(email?.internetMessageId)) return 'recently_sent';
    const from = String(email?.from || '').trim().toLowerCase();
    if (!from || !isOwnAddress(from, own)) return null;
    return (await this._sentByUs(email?.internetMessageId)) ? 'sent_message_id' : null;
  }

  /**
   * A new ticket would be filed for one of our own mailboxes (a hand-off from
   * one team mailbox to another, say): held for a person (reason
   * own_mailbox_requester), never created. When the hold queue is unavailable
   * it is recorded as skipped instead, still never created. Never throws.
   */
  /** The requester a new ticket from this mail would get, when that is one of our own mailboxes; else null. */
  async _ownMailboxRequester(connection, email, intake) {
    const requester = intendedRequester(email, intake);
    if (!requester) return null;
    return isOwnAddress(requester, await this._allOwnAddresses(connection)) ? requester : null;
  }

  async _holdOwnRequester(connection, email, intake, requester) {
    recordIngestSkip(connection.workspaceId, 'own_mailbox_requester');
    logger.warn(`Mailbox ingest decision: hold (own_mailbox_requester) for "${email.subject}" from ${email.from} → ${connection.address}: the requester would be ${requester}, one of our own mailboxes (rule ${intake?.decision?.rule})`);
    try {
      const { default: holdService } = await import('./mailboxHoldService.js');
      if (typeof holdService?.holdMessage !== 'function') throw new Error('mailboxHoldService.holdMessage not available');
      const held = await holdService.holdMessage(connection, email, {
        reason: 'own_mailbox_requester',
        bestGuessTicketId: null,
        candidates: [],
        decision: { rule: 'own_mailbox_requester', details: { ...(intake?.decision?.details || {}), requester, insteadOf: intake?.decision?.rule || null } },
      });
      this._rememberHeld(email.internetMessageId);
      logger.info(`Mailbox ingest held "${email.subject}" from ${email.from} (own_mailbox_requester, hold ${held?.id ?? '?'})`);
      return 'held';
    } catch (err) {
      logger.warn(`Mailbox ingest: hold queue unavailable (${err.message}); "${email.subject}" recorded as skipped (own_mailbox_requester), no ticket`);
      await this._recordSkipped(connection, email, 'own_mailbox_requester');
      return 'skipped';
    }
  }

  /**
   * Mail From the receiving mailbox itself, with the switch on (28 Nov 2026):
   *  1. provably ours (our header or Message-ID, Auto-Submitted, a Message-ID our
   *     sends recorded or remembered; this mailbox counts as one of ours) → skipped
   *     exactly as before, the proof kept on the skipped row;
   *  2. already filed (the same Message-ID) → skipped, nothing written twice;
   *  3. threads onto a ticket by a strict reference only (In-Reply-To/References
   *     against our stored Message-IDs, a TP-n ref in the subject, a plus-address;
   *     never the subject's words, never the sender's recent tickets) → the
   *     team's public reply on that ticket (ingestReply with `mailboxAgent`);
   *  4. anything else → skipped as before. Never a new ticket.
   * Review (28 Nov 2026): automatic and loop mail (auto-reply subjects, Auto-Submitted,
   * Precedence bulk/list/junk, delivery daemons), Outlook recall notices and meeting
   * mail are skipped too; and a mail that already has a held or skipped row is never
   * filed later (a restart or a read/unread flip re-reads it): a person can still add
   * it from Mail review → Skipped. Every skip leaves a row, on every mailbox.
   */
  async _selfSentReply(connection, email, { helpdesk = false } = {}) {
    const gate = await this._selfSentGate(connection, email, { helpdesk });
    if (gate.seen) return 'skipped';
    if (gate.skip) {
      recordIngestSkip(connection.workspaceId, 'self_send');
      logger.info(`Mailbox ingest decision: skip (self_send, ${gate.skip}) for "${email.subject}" from ${email.from} → ${connection.address}`);
      await this._recordSkipped(connection, email, 'self_send', { rule: 'self_send', details: { why: gate.skip, ...(gate.details || {}) } });
      return 'skipped';
    }
    const { ticket, via } = gate;
    const entry = await this.ingestReply(connection, ticket, email, via, { mailboxAgent: mailboxAuthor(connection, email) });
    await this._releaseFollowers(connection, email, ticket, entry, via);
    logger.info(`Mailbox ingest: "${email.subject}" sent from ${connection.address} in Outlook filed on ${ticketDisplayRef(ticket)} as the team's reply (via ${via})`);
    return 'reply';
  }

  /**
   * What _selfSentReply would do with mail From the mailbox itself, without
   * writing anything (the live path and the re-check preview share it):
   * { skip, details } | { seen: true } (already filed or already has a row) |
   * { ticket, via } (file it as the team's reply).
   */
  async _selfSentGate(connection, email, { helpdesk = false } = {}) {
    const own = await this._allOwnAddresses(connection);
    const proof = await this._provenOwnMail(email, own);
    if (proof) return { skip: 'our_own_mail', details: { proof } };
    // Every other loop check, the sender rule aside (it is this mailbox): the strict
    // standard-mailbox list, whatever the mailbox's profile.
    const loop = looksLikeLoopMail(email, null);
    if (loop) return { skip: 'automatic_mail', details: { loop } };
    if (/^\s*recall\s*:/i.test(String(email.subject || ''))) return { skip: 'recall_notice' };
    if (judgeMeetingMail(email)) return { skip: 'meeting_invite' };
    if (await this._alreadyIngested(connection, email.internetMessageId)) return { seen: true };
    if (await this._heldRowExists(connection, email)) return { seen: true };
    // An answer to an approval question (`+ap<key>`) belongs to the approval
    // conversation, never on the thread as a reply: skipped as before.
    const apKey = await import('./approvalConversationService.js')
      .then(({ plusAddressApprovalKey }) => (typeof plusAddressApprovalKey === 'function' ? plusAddressApprovalKey(email, connection.address) : null))
      .catch(() => null);
    if (apKey) return { skip: 'approval_answer' };

    const match = await this.matchEmailToTicket(connection.workspaceId, email, connection.address, { strict: true, helpdesk });
    const ticket = match?.ticket || null;
    if (!ticket) return { skip: 'no_ticket_reference' };
    if (['Deleted', 'Spam'].includes(String(ticket.status))) return { skip: 'ticket_deleted', details: { ticketId: ticket.id } };
    // FreshService gets this mail itself (its address was on it): its sync files it there.
    if (ticket.origin === TICKET_ORIGIN.FRESHSERVICE && await fsTakesThisMail(connection.workspaceId, email, ticket)) {
      return { skip: 'freshservice_receives_it', details: { ticketId: ticket.id } };
    }
    return { ticket, via: match.via };
  }

  /** A held or skipped row for this mail already (this connection, or this workspace)? Never throws. */
  async _heldRowExists(connection, email) {
    const mid = String(email?.internetMessageId || '').trim();
    const key = mid ? mid.slice(0, 255) : `graph:${String(email?.id || '').trim() || 'unknown'}`.slice(0, 255);
    if (!mid && !email?.id) return false;
    const row = await Promise.resolve()
      .then(() => prisma.mailboxHeldMessage.findFirst({
        where: { internetMessageId: key, OR: [{ connectionId: connection.id }, { workspaceId: connection.workspaceId }] },
        select: { id: true },
      }))
      .catch(() => null);
    return Boolean(row);
  }

  /**
   * Mail review → Skipped, in bulk (28 Nov 2026): the proof that each mail is
   * ours, as _provenOwnMail decides it, in three queries for the whole list.
   * `items`: [{ key, email, own }] (own = every address of ours for its mailbox).
   * Returns Map key → proof. Never throws: a failed read proves nothing.
   */
  async provenOwnMany(items) {
    const out = new Map();
    const pending = [];
    for (const { key, email, own } of items || []) {
      const proof = ownMailProof(email, own) || (wasRecentlySent(email?.internetMessageId) ? 'recently_sent' : null);
      if (proof) { out.set(key, proof); continue; }
      const from = String(email?.from || '').trim().toLowerCase();
      const raw = String(email?.internetMessageId || '').trim();
      if (from && raw && isOwnAddress(from, own)) pending.push({ key, raw, bare: raw.replace(/^<|>$/g, '') });
    }
    if (!pending.length) return out;
    const ids = [...new Set(pending.flatMap((p) => [p.raw, `<${p.bare}>`, p.bare]))];
    const locals = referenceLocalParts(pending.map((p) => p.raw));
    try {
      const { ownMailboxWorkspaceIds } = await import('./originalRecipientsService.js');
      const workspaceIds = typeof ownMailboxWorkspaceIds === 'function' ? ownMailboxWorkspaceIds() : [];
      const scope = workspaceIds.length ? { workspaceId: { in: workspaceIds } } : {};
      const [deliveries, entries, sendgrid] = await Promise.all([
        prisma.notificationDelivery.findMany({ where: { ...scope, messageId: { in: ids } }, select: { messageId: true } }),
        prisma.ticketThreadEntry.findMany({ where: { emailMessageId: { in: ids }, source: 'ticketpulse_user' }, select: { emailMessageId: true } }),
        locals.length ? prisma.notificationDelivery.findMany({ where: { ...scope, providerMessageId: { in: locals } }, select: { providerMessageId: true } }) : [],
      ]);
      const sent = new Set([...(deliveries || []).map((d) => d.messageId), ...(entries || []).map((e) => e.emailMessageId)]
        .map((id) => String(id || '').replace(/^<|>$/g, '').toLowerCase()).filter(Boolean));
      const sentLocals = new Set((sendgrid || []).map((d) => String(d.providerMessageId || '')).filter(Boolean));
      for (const p of pending) {
        const local = p.bare.split('@')[0];
        if (sent.has(p.bare.toLowerCase()) || sentLocals.has(local)) out.set(p.key, 'sent_message_id');
      }
    } catch (err) {
      logger.debug(`Mailbox ingest: bulk sent-by-us lookup failed (${err.message}); not proven ours`);
    }
    return out;
  }

  /**
   * The strict ladder (matchEmailToTicket `strict`) for many stored mails at once:
   * our stored Message-IDs (thread entries, then deliveries exact, then SendGrid's
   * x-message-id), the plus-address, then TP-n in the subject. Four queries at most
   * for the whole list. `items`: [{ key, email, mailboxAddress }]. Returns Map key →
   * { ticketId, via }; the caller loads the tickets in its workspace. Never throws.
   */
  async strictTicketsForMany(workspaceId, items) {
    const out = new Map();
    const list = (items || []).map((it) => {
      const refs = referencedMessageIds(it.email);
      const subject = String(it.email?.subject || '');
      const tp = subject.match(/\bTP-(\d{3,})\b/i);
      return {
        ...it,
        refs,
        bare: refs.map((r) => r.replace(/^<|>$/g, '')),
        locals: referenceLocalParts(refs),
        plusTp: plusAddressTicketNumbers(it.email, it.mailboxAddress),
        plusFs: plusAddressFsTicketNumbers(it.email, it.mailboxAddress),
        subjectTp: tp ? Number(tp[1]) : null,
      };
    });
    const ws = Number(workspaceId);
    const allRefs = [...new Set(list.flatMap((i) => i.refs))];
    const allIds = [...new Set(list.flatMap((i) => [...i.refs, ...i.bare]))];
    const allLocals = [...new Set(list.flatMap((i) => i.locals))];
    const tpNumbers = [...new Set(list.flatMap((i) => [...i.plusTp, ...(i.subjectTp ? [i.subjectTp] : [])]))];
    const fsNumbers = [...new Set(list.flatMap((i) => i.plusFs))];
    try {
      const [entries, deliveries, tpTickets, fsTickets] = await Promise.all([
        allRefs.length ? prisma.ticketThreadEntry.findMany({ where: { workspaceId: ws, emailMessageId: { in: allRefs } }, select: { id: true, emailMessageId: true, ticketId: true } }) : [],
        allIds.length || allLocals.length
          ? prisma.notificationDelivery.findMany({
            where: { workspaceId: ws, OR: [{ messageId: { in: allIds } }, { providerMessageId: { in: [...allIds, ...allLocals] } }] },
            select: { id: true, messageId: true, providerMessageId: true, ticketId: true },
          })
          : [],
        tpNumbers.length ? prisma.ticket.findMany({ where: { workspaceId: ws, origin: TICKET_ORIGIN.TICKETPULSE, nativeNumber: { in: tpNumbers } }, select: { id: true, nativeNumber: true } }) : [],
        fsNumbers.length
          ? prisma.ticket.findMany({
            where: { workspaceId: ws, freshserviceTicketId: { in: fsNumbers.map((n) => BigInt(n)) }, OR: [{ origin: TICKET_ORIGIN.FRESHSERVICE }, { mirrorState: 'adopted' }] },
            select: { id: true, freshserviceTicketId: true },
          })
          : [],
      ]);
      const newest = (rows) => rows.sort((a, b) => b.id - a.id)[0] || null;
      const byNative = new Map((tpTickets || []).map((t) => [Number(t.nativeNumber), t.id]));
      const byFs = new Map((fsTickets || []).map((t) => [Number(t.freshserviceTicketId), t.id]));
      for (const i of list) {
        const entry = newest((entries || []).filter((e) => i.refs.includes(e.emailMessageId) && e.ticketId));
        if (entry) { out.set(i.key, { ticketId: entry.ticketId, via: 'threading_headers' }); continue; }
        const ids = new Set([...i.refs, ...i.bare]);
        const exact = newest((deliveries || []).filter((d) => d.ticketId && (ids.has(d.messageId) || ids.has(d.providerMessageId))));
        if (exact) { out.set(i.key, { ticketId: exact.ticketId, via: 'notification_delivery' }); continue; }
        const local = newest((deliveries || []).filter((d) => d.ticketId && i.locals.includes(d.providerMessageId)));
        if (local) { out.set(i.key, { ticketId: local.ticketId, via: 'workflow_mail_ref' }); continue; }
        const plus = i.plusTp.map((n) => byNative.get(n)).find(Boolean);
        if (plus) { out.set(i.key, { ticketId: plus, via: 'plus_address' }); continue; }
        const plusFs = i.plusFs.map((n) => byFs.get(n)).find(Boolean);
        if (plusFs) { out.set(i.key, { ticketId: plusFs, via: 'plus_address_fs' }); continue; }
        const ref = i.subjectTp ? byNative.get(i.subjectTp) : null;
        if (ref) out.set(i.key, { ticketId: ref, via: 'tp_ref' });
      }
    } catch (err) {
      logger.warn(`Mail review: ticket hints for skipped mail not read (${err.message})`);
    }
    return out;
  }

  /** _provenOwnMail against every address of ours, for a stored mail (Mail review). Never throws. */
  async provenOwnMailFor(connection, email) {
    try {
      return await this._provenOwnMail(email, await this._allOwnAddresses(await this._withAliases(connection)));
    } catch {
      return null;
    }
  }

  /** Is `address` one of our own mailboxes (any workspace, aliases, +tags)? Never throws. */
  async isOwnMailboxAddress(connection, address) {
    const a = String(address || '').trim().toLowerCase();
    if (!a) return false;
    return isOwnAddress(a, await this._allOwnAddresses(await this._withAliases(connection)));
  }

  async _ingestOne(connection, email, senderCreates = new Map()) {
    connection = await this._withAliases(connection);
    const helpdesk = isHelpdeskMailbox(connection);
    const loopReason = looksLikeLoopMail(email, connection.address, { helpdesk });
    // Our own mail coming back (24 Nov 2026 mail loop): provably ours (our
    // header, Auto-Submitted from one of our mailboxes, a Message-ID we minted
    // on our domain or one our sends recorded). Never a ticket or a reply;
    // recorded as skipped on every mailbox, so a person can still file it.
    // Unproven mail From another of our mailboxes goes on as any mail does
    // (a Send As reply, an approval answer); mail From this very mailbox keeps
    // today's path below.
    if (loopReason !== 'self_send' && loopReason !== 'missing_sender') {
      const own = await this._allOwnAddresses(connection);
      const proof = await this._provenOwnMail(email, own);
      if (proof) {
        logger.info(`Mailbox ingest decision: skip (self_send, ${proof}) for "${email.subject}" from ${email.from} → ${connection.address}: our own mail`);
        recordIngestSkip(connection.workspaceId, 'self_send');
        // The proof stays on the row: Mail review never offers it as a reply (28 Nov 2026).
        await this._recordSkipped(connection, email, 'self_send', { rule: 'self_send', details: { why: 'our_own_mail', proof } });
        return 'skipped';
      }
    }
    // Mail From this very mailbox (28 Nov 2026): a person's reply sent as the
    // team mailbox in Outlook is filed on its ticket, unless it is provably ours.
    if (loopReason === 'self_send' && await selfSendReplyFilingEnabled(connection.workspaceId)) {
      return this._selfSentReply(connection, email, { helpdesk });
    }
    if (loopReason) {
      logger.debug(`Mailbox ingest skipping message (${loopReason}): ${email.subject}`);
      if (helpdesk) await this._recordSkipped(connection, email, loopReason);
      return 'skipped';
    }

    // Dedupe: has this exact message already been ingested (or held)?
    if (await this._alreadyIngested(connection, email.internetMessageId)) return 'skipped';

    // QA 10-30 #7: mail sent on someone's behalf is credited to the person who wrote it.
    email = await this._creditTheWriter(connection, email);

    // Approvals v3 (16 Sep 2026): a reply to an approval question comes back
    // on `<mailbox>+ap<key>@…` — it belongs to the approval conversation, not
    // to the ticket thread. Handled before any ticket matching.
    try {
      const { default: approvalConversation, plusAddressApprovalKey } = await import('./approvalConversationService.js');
      const apKey = plusAddressApprovalKey(email, connection.address);
      if (apKey) {
        await approvalConversation.answer({
          plusKey: apKey, senderEmail: email.from, senderName: email.fromName || null,
          // bodyPreview is only the first 255 characters: never when the HTML is there.
          bodyText: email.bodyText || (email.bodyHtml ? null : email.bodyPreview) || null, bodyHtml: email.bodyHtml || null,
          via: 'email', emailMessageId: email.internetMessageId || null,
          seenBy: [...(Array.isArray(email.to) ? email.to : [email.to]), ...(Array.isArray(email.cc) ? email.cc : [email.cc])].filter(Boolean),
        });
        logger.info(`Mailbox ingest: approval answer from ${email.from} (+ap${apKey}) recorded`);
        return 'approval_reply';
      }
    } catch (err) {
      // A bad/expired key falls through to the normal ladder so the mail is not lost.
      if (!/not valid|expired|not part of|Type your answer/.test(String(err?.message || ''))) logger.warn(`Approval reply rung failed (${err.message}) — continuing with the ticket ladder`);
      else logger.info(`Approval reply rung declined "${email.subject}" from ${email.from}: ${err.message}`);
    }

    // QA 11-09 #8: a meeting invite (or a reply to one) is not a ticket. Recorded
    // as skipped so a person can still file it; a forwarded invite with the
    // forwarder's own question goes on, without the invite's attendees.
    const meeting = judgeMeetingMail(email);
    if (meeting?.action === 'skip') {
      recordIngestSkip(connection.workspaceId, 'meeting_invite');
      logger.info(`Mailbox ingest decision: skip (meeting_invite, ${meeting.kind}, ${meeting.reason}, via ${meeting.via}) for "${email.subject}" from ${email.from}`);
      await this._recordSkipped(connection, email, 'meeting_invite');
      return 'skipped';
    }
    if (meeting) {
      email = { ...email, meetingInvite: { kind: meeting.kind, via: meeting.via, forwarded: meeting.forwarded, attendees: meeting.attendees } };
      logger.info(`Mailbox ingest: "${email.subject}" from ${email.from} is a forwarded invite with a question — filed without its ${meeting.attendees.length} attendee(s)`);
    }

    // Agent sender? Parse the body ONCE (forward header block / quoted From)
    // BEFORE the ladder so rung 4 never runs against the agent (FW-2).
    const agent = await agentIntake.resolveAgentSender(connection.workspaceId, email.from);
    const ctx = agent ? await agentIntake.prepareAgentContext(connection, email, agent) : null;

    const match = await this.matchEmailToTicket(connection.workspaceId, email, connection.address, {
      subject: ctx ? ctx.subjectForMatch : undefined,
      recencySender: ctx ? ctx.recencySender : email.from,
      helpdesk,
    });
    if (match?.skip) {
      recordIngestSkip(connection.workspaceId, match.reason);
      logger.info(`Mailbox ingest decision: skip (${match.reason}) for "${email.subject}" from ${email.from}${match.ticketId ? ` — FreshService ticket ${match.ticketId} receives this mail itself` : ''}`);
      // Every mailbox keeps a record (2 Dec 2026): Accounting's skips left no trace at all.
      await this._recordSkipped(connection, email, match.reason);
      return 'skipped';
    }
    if (match?.hold) {
      // Two or more plausible FreshService tickets (23 Sep 2026): never guess,
      // never drop — park it with the candidates for a person.
      return this._holdOrFallback(connection, email, {
        kind: 'ambiguous_ticket',
        agent,
        bestGuessTicketId: match.bestGuessTicketId ?? null,
        candidates: { tickets: match.candidates || [] },
        decision: { rule: match.rule || 'fs_subject_sender_ambiguous', details: { candidates: (match.candidates || []).map((c) => c.displayRef || c.id) } },
      }, 'ambiguous_ticket', senderCreates);
    }
    if (match?.ticket) {
      const entry = await this.ingestReply(connection, match.ticket, email, match.via, { agent, ctx });
      await this._releaseFollowers(connection, email, match.ticket, entry, match.via);
      return 'reply';
    }
    let relatedTicketId = match?.relatedTicketId || null;

    // Rung 0 (RL-3): reply evidence. Last matching attempt on TP-refs found
    // in the body head (token-stripped subjects, quoted acks) before the
    // decision table runs.
    const reply = agentIntake.looksLikeReply(email);
    for (const nativeNumber of reply.bodyRefs.tp) {
      const ticket = await prisma.ticket.findFirst({
        where: { workspaceId: connection.workspaceId, nativeNumber, origin: TICKET_ORIGIN.TICKETPULSE },
      });
      if (ticket) {
        const entry = await this.ingestReply(connection, ticket, email, 'body_ref', { agent, ctx });
        await this._releaseFollowers(connection, email, ticket, entry, 'body_ref');
        return 'reply';
      }
    }

    // Rung 3b (23 Sep 2026): a FreshService number in the quoted body of a
    // token-stripped reply. Same rule as rung 3 — ours unless FreshService
    // itself was a recipient.
    for (const fsNumber of reply.bodyRefs.fs) {
      const ticket = await prisma.ticket.findFirst({
        // Any origin (12 Oct 2026): FreshService mails the requester about the COPY of a Ticket
        // Pulse ticket too, and the answer carries only the FreshService number.
        where: { workspaceId: connection.workspaceId, freshserviceTicketId: BigInt(fsNumber) },
      });
      if (!ticket) continue;
      // Same rule as rung 3 (10 Nov 2026): a fresh mail that only mentions a ticket closed
      // long ago is a new request, linked to it, not an answer that reopens it.
      if (endedLongAgo(ticket) && !reply.strongEvidence.length) {
        relatedTicketId = relatedTicketId || ticket.id;
        logger.info(`Mailbox ingest: body names FreshService #${fsNumber}, closed long ago — new request linked to ticket ${ticket.id} (from ${email.from})`);
        break;
      }
      if (await fsTakesThisMail(connection.workspaceId, email, ticket)) {
        recordIngestSkip(connection.workspaceId, 'freshservice_ref');
        logger.info(`Mailbox ingest decision: skip (freshservice_ref, body) for "${email.subject}" from ${email.from} — FreshService ticket ${ticket.id} receives this mail itself`);
        await this._recordSkipped(connection, email, 'freshservice_ref');
        return 'skipped';
      }
      const entry = await this.ingestReply(connection, ticket, email, 'fs_body_ref', { agent, ctx });
      await this._releaseFollowers(connection, email, ticket, entry, 'fs_body_ref');
      return 'reply';
    }

    // DS hand-over follow-ups: new mail from a partner team (an enabled
    // hand-over row's address) may be a forward of someone's request; then it
    // is filed for that person, as an agent's forward is.
    const partner = agent ? null : await this._partnerTeamFor(connection.workspaceId, email);
    const intake = await agentIntake.classifyIntake(connection, email, {
      knownReferenceFound: false, agent, ctx,
      ...(partner ? { partner, ownAddresses: await this._allOwnAddresses(connection) } : {}),
    });
    const policy = agentIntake.newTicketPolicy(connection);
    logger.info(`Mailbox ingest decision: ${intake.kind} (rule ${intake.decision.rule}) for "${email.subject}" from ${email.from} → ${connection.address}`, {
      workspaceId: connection.workspaceId, connectionId: connection.id, internetMessageId: email.internetMessageId, policy, ...intake.decision.details,
    });

    // Mail thread gaps (Dec 2026): before a reply is held (or an agent's copied reply
    // opens a second ticket), a reply to held mail already filed on a ticket, or the
    // same Outlook conversation as exactly one ticket with someone on it, joins that
    // ticket exactly as a header match would. Two tickets: held with both as candidates.
    const convo = await this._conversationMatch(connection, email, { intake, reply });
    if (convo?.ticket) {
      logger.info(`Mailbox ingest decision: reply via ${convo.via} for "${email.subject}" from ${email.from} → ${ticketDisplayRef(convo.ticket)} (instead of ${intake.decision.rule})`, {
        workspaceId: connection.workspaceId, connectionId: connection.id, internetMessageId: email.internetMessageId, ...convo.details,
      });
      // A conversation link (no reference) adds nobody to the ticket's "Also for" (review I1).
      const entry = await this.ingestReply(connection, convo.ticket, email, convo.via, {
        agent, ctx, ...(convo.via === 'conversation_id' ? { skipCcMerge: true } : {}),
      });
      await this._releaseFollowers(connection, email, convo.ticket, entry, convo.via);
      return 'reply';
    }
    if (convo?.followUp) {
      // The conversation's ticket ended long ago (review I3): a person decides, as for a follow-up.
      const t = convo.followUp;
      logger.info(`Mailbox ingest: "${email.subject}" from ${email.from} is in the conversation of ${ticketDisplayRef(t)}, which ended long ago — held as a possible follow-up`);
      return this._holdOrFallback(connection, email, {
        ...intake,
        bestGuessTicketId: t.id,
        candidates: [{ ticketId: t.id, why: 'same Outlook conversation; the ticket ended more than 14 days ago' }],
        decision: { rule: 'conversation_ended_long_ago', details: { ...intake.decision.details, insteadOf: intake.decision.rule, ticketId: t.id } },
      }, 'possible_follow_up', senderCreates);
    }
    if (convo?.ambiguous?.length) {
      const list = convo.ambiguous;
      logger.info(`Mailbox ingest: "${email.subject}" from ${email.from} belongs to a conversation on ${list.length} tickets (${list.map((a) => ticketDisplayRef(a.ticket)).join(', ')}) — held for a person`);
      return this._holdOrFallback(connection, email, {
        ...intake,
        bestGuessTicketId: list[0].ticket.id,
        candidates: list.map((a) => ({ ticketId: a.ticket.id, why: a.why })),
        decision: { rule: convo.rule, details: { ...intake.decision.details, insteadOf: intake.decision.rule, tickets: list.map((a) => a.ticket.id) } },
      }, 'ambiguous_ticket', senderCreates);
    }
    if (convo?.weak?.length) intake.conversationTickets = convo.weak;

    // Following up on an existing case belongs on that case's ticket (11 Nov 2026).
    // Before an agent's copied mail, or a reply this mailbox would turn into a ticket
    // anyway (policy = create), becomes a NEW ticket: does a ticket about the same
    // matter exist, open or closed? Then a person (or Mail triage) decides.
    // Fresh mail from a requester is left alone: a repeating alert or a common
    // subject would hold in bulk, and ticket grouping already judges those.
    const mayBeFollowUp = intake.kind === 'agent_cc' || (intake.kind === 'external_reply_unknown' && policy === 'create');
    // Invoice match, Live only (24 Nov 2026): the same invoice from the same vendor on an
    // OPEN ticket is a hard link. It joins the follow-up candidates above, and a
    // non-agent's FW/Fwd new mail is held as a possible follow-up of that ticket (Mail
    // triage then attaches it when it is "sure"). An agent's parsed forward and
    // automatic senders keep today's path. Off and Shadow change nothing here; the
    // after-intake record notes whether Live would have acted on this mail.
    const forwardLike = isForwardMail(email, intake, agent) && !looksAutomated(email.from);
    this._traceInvoice(email, { intakeKind: intake.kind, liveEligible: mayBeFollowUp || forwardLike });
    const invoice = mayBeFollowUp || forwardLike ? await this._invoiceMatchesNow(connection, email) : null;
    const invoiceMatches = invoice?.matches || [];
    if (mayBeFollowUp || (forwardLike && invoiceMatches.length)) {
      const found = await this._followUpCandidates(connection, email, ctx, invoiceMatches);
      if (found) {
        // 2 Dec 2026: a repeat reminder for the same invoice, from the ticket's own
        // sender, answering a message on that ticket (same_invoice_attach_mode_ws<id>:
        // shadow records the verdict on the held row; live adds it like Mail review).
        const sameInvoice = agent ? null : await this._sameInvoiceThread(connection, email, found);
        const held = {
          ...intake,
          bestGuessTicketId: found.bestGuessTicketId,
          candidates: found.candidates,
          decision: {
            rule: 'possible_follow_up',
            details: {
              ...intake.decision.details,
              matched: found.rules, // same_subject | shared_number | same_invoice
              candidateCount: found.total,
              bestGuessOpen: found.bestGuessOpen,
              insteadOf: intake.decision.rule,
              ...(sameInvoice?.record ? { sameInvoice: sameInvoice.record } : {}),
            },
            // What the match saw, for Mail triage (it reads the file names from here).
            ...(invoice ? { invoiceMatch: { mode: 'live', matches: invoiceMatches, attachmentNames: invoice.attachmentNames } } : {}),
          },
        };
        if (sameInvoice?.attachTo) {
          const outcome = await this._attachSameInvoice(connection, email, held, sameInvoice);
          if (outcome) return outcome;
        }
        logger.info(`Mailbox ingest: "${email.subject}" from ${email.from} looks like a follow-up (${found.rules.join(' + ')}; ${found.total} ticket(s)) — held instead of a new ticket`);
        return this._holdOrFallback(connection, email, held, 'possible_follow_up', senderCreates);
      }
    }

    switch (intake.kind) {
    case 'forward':
    case 'agent_cc':
    case 'fresh':
      break; // → create below
    case 'external_reply_unknown':
      if (policy === 'create') {
        logger.info(`Mailbox ingest: policy=create — creating despite reply evidence (${intake.decision.rule}) for "${email.subject}"`);
        break;
      }
      return this._holdOrFallback(connection, email, intake, 'unknown_reference', senderCreates);
    case 'agent_no_requester':
      return this._holdOrFallback(connection, email, intake, 'agent_reply_no_requester', senderCreates);
    case 'ambiguous_sender':
      return this._holdOrFallback(connection, email, intake, 'ambiguous_sender', senderCreates);
    default:
      break;
    }

    // A ticket for one of our own mailboxes is refused in _createWithCap (held).
    return this._createWithCap(connection, email, relatedTicketId ? { ...intake, relatedTicketId } : intake, senderCreates);
  }

  /**
   * A repeat reminder for an invoice that already has a ticket (2 Dec 2026).
   * Every follow-up candidate is judged (utils/mailReferences.js
   * sameInvoiceThreadVerdict); the mail joins a ticket only when exactly one
   * passes. Returns null (mode off, or no invoice number on the mail), else
   * { record, attachTo }: `record` goes on the held row's decision
   * (details.sameInvoice), `attachTo` is set only in live mode, with a passing
   * ticket and a sender whose domain passed DMARC. Read-only; never throws.
   */
  async _sameInvoiceThread(connection, email, found) {
    try {
      const mode = await sameInvoiceAttachMode(connection.workspaceId);
      if (mode === 'off') return null;
      const refs = referencesOf(email);
      if (!refs.invoice.length) return null;
      const ids = [...new Set([found?.bestGuessTicketId, ...(found?.candidates || []).map((c) => c?.ticketId)]
        .map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 6);
      if (!ids.length) return null;
      const senderIsOurs = await this.isOwnMailboxAddress(connection, email.from);
      const results = [];
      for (const ticketId of ids) results.push(await this._sameInvoiceVerdictFor(connection, email, ticketId, { senderIsOurs, refs }));
      const pick = pickSameInvoiceTicket(results);
      const chosen = pick.attach ? results.find((r) => r.ticketId === pick.ticketId) : null;
      const auth = senderAuthentication(email.authenticationResults);
      const record = {
        mode,
        wouldAttach: pick.attach,
        ticketId: pick.attach ? pick.ticketId : null,
        refs: refs.invoice,
        ...(pick.attach ? { evidence: pick.verdict.evidence, quiet: pick.verdict.quiet } : { why: pick.why }),
        ...(pick.ticketIds ? { ticketIds: pick.ticketIds } : {}),
        checked: results.map((r) => ({ ticketId: r.ticketId, why: r.verdict.why })),
        auth,
      };
      if (mode !== 'live' || !chosen) return { record, attachTo: null };
      if (auth !== 'pass') {
        logger.info(`Mailbox ingest: "${email.subject}" from ${email.from} would join ticket ${chosen.ticketId} (same invoice, same thread) but the sender's domain did not pass DMARC (${auth}) — held`);
        return { record: { ...record, heldBecause: 'sender_not_authenticated' }, attachTo: null };
      }
      return { record, attachTo: { ticket: chosen.ticket, quiet: Boolean(chosen.verdict.quiet) } };
    } catch (err) {
      logger.warn(`Mailbox ingest: same-invoice check failed for "${email.subject}" (${err.message}) — holding as before`);
      return null;
    }
  }

  /** The facts about one candidate ticket, and its verdict. Every read is soft: a failed one counts against attaching. */
  async _sameInvoiceVerdictFor(connection, email, ticketId, { senderIsOurs, refs }) {
    const soft = (fn, fallback) => Promise.resolve().then(fn).catch((err) => {
      logger.warn(`Mailbox ingest: same-invoice check read failed (${err.message}) — holding as before`);
      return fallback;
    });
    const ticket = await soft(() => prisma.ticket.findFirst({
      where: { id: Number(ticketId), workspaceId: connection.workspaceId },
      include: { requester: { select: { id: true, email: true, name: true } } },
    }), null);
    if (!ticket) return { ticketId, ticket: null, verdict: { attach: false, why: 'no_ticket' } };
    const where = { workspaceId: connection.workspaceId, resolvedTicketId: ticket.id };
    const [baseStatus, link, entries, filed] = await Promise.all([
      soft(() => statusService.resolveBaseStatus(ticket.workspaceId, ticket.status), null),
      soft(() => prisma.ticketLink.findFirst({ where: { ticketId: ticket.id, kind: { in: ['merged_into', 'duplicate_of'] } }, select: { id: true } }), { id: 'unknown' }),
      soft(() => prisma.ticketThreadEntry.findMany({
        where: { ticketId: ticket.id, workspaceId: connection.workspaceId },
        select: { emailMessageId: true, actorEmail: true, incoming: true, authorType: true },
        orderBy: { id: 'asc' },
        take: 300,
      }), []),
      // Mail filed on the ticket from Mail review (attached), or the held mail that opened it (created).
      soft(() => prisma.mailboxHeldMessage.findMany({ where: { ...where, status: { in: ['attached', 'created'] } }, select: { internetMessageId: true, status: true }, take: 100 }), []),
    ]);
    const filedRows = Array.isArray(filed) ? filed : [];
    // The opening mail's own In-Reply-To / References, when it was filed from the hold queue.
    const opener = filedRows.some((h) => h.status === 'created')
      ? await soft(() => prisma.mailboxHeldMessage.findFirst({ where: { ...where, status: 'created' }, select: { emailPayload: true } }), null)
      : null;
    const list = Array.isArray(entries) ? entries : [];
    const verdict = sameInvoiceThreadVerdict({
      workspaceId: connection.workspaceId,
      ticket,
      baseStatus,
      endedAt: ticketEndedAt(ticket),
      merged: Boolean(link),
      sender: email.from,
      senderIsOurs: Boolean(senderIsOurs),
      ticketSenders: [
        ticket.requester?.email,
        ...list.filter((e) => e.incoming === true && e.authorType !== 'agent').map((e) => e.actorEmail),
      ].filter(Boolean),
      mailInvoiceRefs: refs.invoice,
      ticketRefs: [...referencesInText(ticket.subject), ...referencesInText(String(ticket.descriptionText || '').slice(0, 2048))],
      threadIds: threadingIds(email),
      ticketMessageIds: [
        ...list.map((e) => e.emailMessageId),
        ...filedRows.map((h) => h.internetMessageId),
        ...(opener?.emailPayload ? threadingIds(opener.emailPayload) : []),
      ].filter(Boolean),
    });
    return { ticketId: ticket.id, ticket, verdict };
  }

  /**
   * Live mode: the reminder is filed as a held row and added to its ticket
   * through the hold queue's own "Add to ticket" (mailboxHoldService.attach), so
   * it is a public requester entry under the normal reopen and notify rules and
   * shows in Mail review's Done list (resolved by auto:same_invoice_thread). A
   * ticket whose base status is Resolved or Closed gets it quietly (no reopen,
   * no "Requester replied"). Returns 'reply', 'held' when the row was written but
   * the add failed (a person decides), or null to hold as usual.
   */
  async _attachSameInvoice(connection, email, held, sameInvoice) {
    const { ticket, quiet } = sameInvoice.attachTo;
    let row = null;
    try {
      const { default: holdService } = await import('./mailboxHoldService.js');
      if (typeof holdService?.holdMessage !== 'function' || typeof holdService?.attach !== 'function') return null;
      row = await holdService.holdMessage(connection, email, {
        reason: 'possible_follow_up',
        bestGuessTicketId: ticket.id,
        candidates: held.candidates || [],
        decision: { ...held.decision, details: { ...held.decision.details, sameInvoice: { ...sameInvoice.record, applied: true } } },
      });
      this._rememberHeld(email.internetMessageId);
      if (row?.duplicate) return 'held';
      await holdService.attach(row.id, ticket.id, SAME_INVOICE_ACTOR, { workspaceId: connection.workspaceId, ...(quiet ? { reopen: false } : {}) });
      logger.info(`Mailbox ingest: "${email.subject}" from ${email.from} is the same invoice (${sameInvoice.record.refs.join(', ')}) answering a message on ${ticketDisplayRef(ticket)} — added to it${quiet ? ' quietly (closed)' : ''}, held row #${row.id} filed as attached`);
      return 'reply';
    } catch (err) {
      logger.warn(`Mailbox ingest: adding "${email.subject}" to ${ticketDisplayRef(ticket)} failed (${err.message}) — ${row?.id ? `held row #${row.id} stays for a person` : 'holding as usual'}`);
      return row?.id ? 'held' : null;
    }
  }

  /**
   * Mail thread gaps (Dec 2026). After the ladder and the decision table found no
   * ticket, for mail that reads as a reply (never a forward) whose intake kind
   * would be held, or an agent's copied reply:
   *  1. its In-Reply-To / References name held mail a person (or a rule) already
   *     filed on a ticket → that ticket (via 'held_parent');
   *  2. it is in the same Outlook conversation (Graph conversationId), in this
   *     mailbox, as exactly ONE ticket (review I2: any second ticket in the
   *     conversation means a person decides, with all of them as candidates and
   *     people in common picking the best guess), and (review I1) someone on the
   *     mail is one of that ticket's own people outside the team (its requester,
   *     or an outside address already on its Cc/To; never an agent, never one of
   *     our mailboxes) and the subject, peeled of prefixes and outside-mail tags,
   *     is the ticket's → that ticket (via 'conversation_id').
   *     A ticket that ended long ago → { followUp: ticket } (review I3, held as a
   *     possible follow-up). An agent's copied reply (agent_cc) against a closed
   *     ticket keeps the old follow-up path → { weak }.
   * The conversation without those → { weak: [ticketIds] } (candidates only).
   * Otherwise null. Own mail never gets here (the loop and own-mail guards run
   * first). Never throws.
   */
  async _conversationMatch(connection, email, { intake = null, reply = null } = {}) {
    try {
      if (!CONVERSATION_KINDS.includes(intake?.kind)) return null;
      const evidence = reply || agentIntake.looksLikeReply(email);
      if (!evidence?.isReply || evidence.subjectPrefixKind === 'forward') return null;
      const workspaceId = connection.workspaceId;

      const parents = await ticketsOfFiledParents(workspaceId, email);
      if (parents.length === 1) {
        return { ticket: parents[0].ticket, via: 'held_parent', details: { parentHeldId: parents[0].heldId } };
      }
      if (parents.length > 1) {
        return { ambiguous: parents.map((p) => ({ ticket: p.ticket, why: 'answers held mail that was added to this ticket' })), rule: 'held_parent_ambiguous' };
      }

      const conversationId = conversationIdOf(email);
      if (!conversationId) return null;
      const found = await ticketsInConversation({ workspaceId, connectionId: connection.id, conversationId });
      if (!found.length) return null;
      const own = await this._allOwnAddresses(connection);
      const people = mailParticipants(email);
      const customers = await ticketCustomers(workspaceId, found.map((f) => f.ticket.id), own);
      const subject = normalizeThreadSubject(email.subject);
      // Review N1 (12 Dec 2026): the person in common must be outside the team. A ticket a
      // technician raised for themselves has an agent as requester; two agents replying to
      // each other in that conversation are an internal discussion, never a public reply.
      // Agents-only mail is HELD (not filed as a private note: at intake nobody has looked
      // at it, and a held row lets a person decide; the cascade's privateNote is for mail
      // that answers a filed message by reference).
      const outside = new Set(await outsidePeople(workspaceId, email, own));
      const scored = found.map((f) => ({
        ...f,
        shared: sharedParticipants(people, customers.get(f.ticket.id) || new Set(), own).filter((a) => outside.has(a)),
        sameSubject: isDistinctiveSubject(subject) && normalizeThreadSubject(f.ticket.subject) === subject,
      }));
      if (scored.length > 1) {
        // People in common pick the best guess; recency breaks ties (found is newest first).
        const ordered = [...scored].sort((a, b) => b.shared.length - a.shared.length || b.lastAt - a.lastAt);
        return {
          ambiguous: ordered.map((f) => ({ ticket: f.ticket, why: `same Outlook conversation; ${f.shared.length ? `${f.shared.length} of its people on this mail` : 'none of its people on this mail'}` })),
          rule: 'conversation_ambiguous',
        };
      }
      const [hit] = scored;
      if (!hit.shared.length || !hit.sameSubject) {
        logger.info(`Mailbox ingest: "${email.subject}" from ${email.from} shares an Outlook conversation with ${ticketDisplayRef(hit.ticket)} but ${hit.shared.length ? 'the subject differs' : 'none of its requester or outside Cc is on it'} — not filed there`);
        return { weak: [hit.ticket.id] };
      }
      if (endedLongAgo(hit.ticket)) return { followUp: hit.ticket };
      if (intake.kind === 'agent_cc' && await this._isClosedOrResolved(hit.ticket)) return { weak: [hit.ticket.id] };
      return { ticket: hit.ticket, via: 'conversation_id', details: { conversationVia: hit.via, shared: hit.shared.slice(0, 5) } };
    } catch (err) {
      logger.warn(`Mailbox ingest: conversation check failed for "${email?.subject}" (${err.message}) — continuing`);
      return null;
    }
  }

  /**
   * A mail was just filed on a ticket: held mail that answers it (its Message-ID
   * in their In-Reply-To / References) or shares its Outlook conversation follows
   * it there (mailboxHoldService.releaseRelated, received order, the normal attach
   * path). Inside a poll batch the release waits until the batch is done and is
   * capped per batch (review, 12 Dec 2026: a poll cycle is never stretched by a
   * long cascade); outside one (the webhook worker) it runs at once. Never throws;
   * a failure leaves the held mail for a person.
   */
  async _releaseFollowers(connection, email, ticket, entry = null, via = null) {
    try {
      if (!ticket?.id || !connection?.workspaceId) return null;
      const source = {
        workspaceId: connection.workspaceId,
        connectionId: connection.id,
        // Every address of ours (aliases, every mailbox) is known to the guards (review I6).
        connection,
        internetMessageId: email?.internetMessageId || null,
        conversationId: conversationIdOf(email),
      };
      if (!source.internetMessageId && !source.conversationId) return null;
      if (!this._pendingReleases) this._pendingReleases = [];
      this._pendingReleases.push({
        source,
        ticketId: ticket.id,
        opts: { cause: entry?.id ? `cascade_from_entry_${entry.id}` : 'cascade_from_mail', triggeredBy: `incoming mail (${via || 'reply'})`, actor: CONVERSATION_ACTOR },
      });
      if (this._batchDepth > 0) return null;
      return await this._flushReleases();
    } catch (err) {
      logger.warn(`Mailbox ingest: held follow-ups of "${email?.subject}" not released (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * Run the waiting cascades, at most `cap` held mails in all. Review N2 (12 Dec
   * 2026): nothing is dropped. A job the budget did not reach stays in the queue,
   * and a job cut short goes back with the mail it already released as extra
   * starting points (so a chain continues where it stopped); the mailbox tick
   * runs the queue again on the next poll. Never throws.
   */
  async _flushReleases({ cap = RELEASE_CAP_PER_FLUSH } = {}) {
    const jobs = this._pendingReleases || [];
    this._pendingReleases = [];
    if (!jobs.length) return [];
    const released = [];
    const carry = [];
    try {
      const { default: holdService } = await import('./mailboxHoldService.js');
      if (typeof holdService?.releaseRelated !== 'function') return released;
      let budget = cap;
      for (const job of jobs) {
        if (budget <= 0) { carry.push(job); continue; }
        const got = (await holdService.releaseRelated(job.source, job.ticketId, { ...job.opts, max: budget }).catch(() => [])) || [];
        budget -= got.length;
        released.push(...got);
        if (got.length && budget <= 0) {
          // Possibly cut short: try again next poll from where it stopped (a finished job finds nothing).
          carry.push({ ...job, opts: { ...job.opts, extraSeeds: [...(job.opts.extraSeeds || []), ...got.map((r) => r.seed).filter(Boolean)] } });
          logger.info(`Mailbox ingest: cascade for ticket ${job.ticketId} cut short at the cap (${cap}); it continues on the next poll`);
        }
      }
      if (carry.length) logger.info(`Mailbox ingest: ${carry.length} held-mail release(s) carried over to the next poll (cap ${cap})`);
    } catch (err) {
      logger.warn(`Mailbox ingest: held follow-ups not released (non-fatal): ${err.message}`);
    }
    // Anything queued while this ran stays too.
    this._pendingReleases = [...carry, ...(this._pendingReleases || [])];
    return released;
  }

  /** Tickets this mail may be following up on (followUpCandidateService), or null. Never throws. */
  async _followUpCandidates(connection, email, ctx = null, invoiceMatches = []) {
    try {
      const { findFollowUpCandidates } = await import('./followUpCandidateService.js');
      return await findFollowUpCandidates(connection.workspaceId, {
        subject: ctx?.subjectForMatch || email.subject,
        normalize: normalizeSubjectForMatch,
        isOpen: async (status) => ['Open', 'Pending'].includes(await statusService.resolveBaseStatus(connection.workspaceId, status)),
        invoiceMatches,
      });
    } catch (err) {
      logger.warn(`Mailbox ingest: follow-up check failed for "${email.subject}" (${err.message}) — continuing`);
      return null;
    }
  }

  /** FreshService closes a merged ticket with a link to the one that survives; the reply belongs there. */
  async _followMerge(row) {
    try {
      const link = await prisma.ticketLink.findFirst({
        where: { ticketId: row.id, kind: { in: ['merged_into', 'duplicate_of'] } }, select: { relatedTicketId: true }, orderBy: { id: 'desc' },
      });
      if (!link?.relatedTicketId) return row;
      const target = await prisma.ticket.findUnique({ where: { id: link.relatedTicketId } });
      return target && target.workspaceId === row.workspaceId ? target : row;
    } catch {
      return row;
    }
  }

  /** A skip on a helpdesk mailbox leaves a row a person can see (and still turn into a ticket). Never throws. */
  async _recordSkipped(connection, email, reason, decision = null) {
    try {
      const { default: holdService } = await import('./mailboxHoldService.js');
      if (typeof holdService?.recordSkipped === 'function') {
        await (decision ? holdService.recordSkipped(connection, email, reason, { decision }) : holdService.recordSkipped(connection, email, reason));
      }
      this._rememberHeld(email.internetMessageId);
    } catch (err) {
      logger.warn(`Mailbox ingest: skip not recorded for "${email.subject}" (${err.message})`);
    }
  }

  /**
   * Per-cycle create caps (loops the header checks didn't catch), then create.
   * Look-alike mail (same sender + normalised subject) is held from the 4th;
   * different subjects from one sender only from the 26th (9 Nov 2026).
   * The same words with different long numbers (invoices, or alerts that each
   * carry an incident id) are held from the 11th (11 Nov 2026).
   *
   * Every ingest create comes through here, the hold queue's "create when the
   * queue is down" fallback too. A ticket is never filed for one of our own
   * mailboxes (24 Nov 2026 mail loop: its acknowledgement would go to that
   * mailbox and come back): held (reason own_mailbox_requester) so a person
   * files it, or recorded as skipped when the hold queue is down; never created.
   */
  async _createWithCap(connection, email, intake, senderCreates) {
    const requester = await this._ownMailboxRequester(connection, email, intake);
    if (requester) return this._holdOwnRequester(connection, email, intake, requester);
    const { senderKey, subjectKey, shapeKey } = senderBurstKeys(email);
    const sameSubject = senderCreates.get(subjectKey) || 0;
    const sameShape = shapeKey ? (senderCreates.get(shapeKey) || 0) : 0;
    const total = senderCreates.get(senderKey) || 0;
    // 2 Dec 2026: an invoicing platform sends one mail per invoice, every one titled
    // "New Invoice from <vendor>". A mail whose reference numbers (subject + body head)
    // none of this look-alike run's earlier mails carried is a new invoice, not a
    // repeat. The run remembers every reference it saw, created or held. At most 10
    // such passes per look-alike subject per cycle (the same-words cap), and never for
    // mail that says it is automatic or reads like a helpdesk acknowledgement.
    const refsKey = `${subjectKey}\u0000refs`;
    const passKey = `${subjectKey}\u0000distinct`;
    const seenRefs = senderCreates.get(refsKey) || [];
    const mailRefs = referencesOf(email).all;
    senderCreates.set(refsKey, [...seenRefs, ...mailRefs].slice(-200));
    const passes = senderCreates.get(passKey) || 0;
    const distinct = sameSubject >= MAX_SAME_SUBJECT_CREATES_PER_CYCLE && mailRefs.length && passes < MAX_SAME_SHAPE_CREATES_PER_CYCLE
      && !automaticMailReason(email) && !looksLikeHelpdeskAck({ subject: email.subject, text: referenceBodyHead(email) })
      ? distinctReference(mailRefs, seenRefs) : null;
    if (distinct) {
      senderCreates.set(passKey, passes + 1);
      logger.info(`Mailbox ingest: burst guard: distinct reference ${distinct}, not a duplicate ("${email.subject}" from ${senderKey})`);
    }
    let over = sameSubject >= MAX_SAME_SUBJECT_CREATES_PER_CYCLE && !distinct
      ? { kind: 'same_subject', cap: MAX_SAME_SUBJECT_CREATES_PER_CYCLE }
      : sameShape >= MAX_SAME_SHAPE_CREATES_PER_CYCLE ? { kind: 'same_shape', cap: MAX_SAME_SHAPE_CREATES_PER_CYCLE }
        : total >= MAX_CREATES_PER_SENDER_PER_CYCLE ? { kind: 'sender_total', cap: MAX_CREATES_PER_SENDER_PER_CYCLE } : null;
    // 2 Dec 2026 (API Dev): a sender a never_noise rule vouches for (a monitoring
    // backup channel) writes most during a real outage — exactly when the cap trips.
    // Its mail is never held as a burst. A failed rule lookup keeps the hold.
    if (over) {
      const veto = await Promise.resolve()
        .then(async () => {
          const { default: noiseRuleService } = await import('./noiseRuleService.js');
          return noiseRuleService.evaluateNeverNoise(connection.workspaceId, {
            subject: email.subject || null, description: referenceBodyHead(email), requesterEmail: senderKey,
          });
        })
        .catch(() => null);
      if (veto?.vetoed) {
        logger.info(`Mailbox ingest: burst guard: never-noise rule "${veto.ruleName}" vouches for ${senderKey}, not held ("${email.subject}")`);
        over = null;
      }
    }
    if (over) {
      const what = over.kind === 'same_subject' ? 'look-alike' : over.kind === 'same_shape' ? 'same-words' : 'per-sender';
      // Never dropped, on any mailbox: a person decides (30 days of IT had two such bursts).
      // Until 9 Nov 2026 a standard mailbox skipped this mail silently, so an alert storm
      // to patickets@ / fetickets@ could vanish (API Dev review).
      logger.warn(`Mailbox ingest: sender ${senderKey} exceeded the ${what} create cap (${over.cap}) this cycle — holding "${email.subject}"`);
      return this._holdOrFallback(connection, email, {
        ...intake,
        decision: { rule: 'sender_burst', details: { cap: over.cap, kind: over.kind, sender: senderKey, ...(over.kind === 'same_subject' ? { subjectKey: burstSubjectKey(email.subject) } : {}) } },
      }, 'sender_burst', new Map());
    }
    senderCreates.set(subjectKey, sameSubject + 1);
    if (shapeKey) senderCreates.set(shapeKey, sameShape + 1);
    senderCreates.set(senderKey, total + 1);

    await this.createTicketFromEmail(connection, email, intake);
    return 'created';
  }

  /**
   * Hand the message to the hold queue (RL-4, built in parallel — contract:
   * mailboxHoldService.holdMessage(connection, email, {reason, bestGuessTicketId,
   * candidates, decision}) → {id}, idempotent on connection + Message-ID).
   * When the service is missing or throws: create ONLY when the mailbox
   * policy is 'create', otherwise remember the id and skip (the delta poller
   * will re-see it once the queue exists).
   */
  async _holdOrFallback(connection, email, intake, reason, senderCreates) {
    const policy = agentIntake.newTicketPolicy(connection);
    let bestGuessTicketId = intake.bestGuessTicketId ?? null;
    let candidates = intake.candidates || [];
    let decision = intake.decision;
    // Mail thread gaps (Dec 2026): a reply that still has to wait gets ranked ticket
    // candidates (subject with reply prefixes and outside-mail tags peeled off,
    // people in common, recency) so Mail review offers a one-click add. Hints only.
    const hasTicketCandidates = Array.isArray(candidates) && candidates.some((c) => c && typeof c === 'object' && Number(c.ticketId) > 0);
    if (THREAD_CANDIDATE_REASONS.includes(reason) && !hasTicketCandidates) {
      const thread = await threadCandidates(connection.workspaceId, email, {
        own: await this._allOwnAddresses(connection),
        extra: intake.conversationTickets || [],
      });
      if (thread?.candidates?.length) {
        if (bestGuessTicketId === null) bestGuessTicketId = thread.bestGuessTicketId ?? null;
        // Plain addresses (the "Create ticket for…" chooser) stay; otherwise the tickets are the candidates.
        const addresses = Array.isArray(candidates) ? candidates.filter((c) => typeof c === 'string' && c.includes('@')) : [];
        if (!addresses.length) candidates = thread.candidates.map(({ ticketId, why }) => ({ ticketId, why }));
        decision = {
          ...(decision || {}),
          details: { ...(decision?.details || {}), threadCandidates: thread.candidates.map(({ ticketId, score, why }) => ({ ticketId, score, why })) },
        };
      }
    }
    if (bestGuessTicketId === null && !intake.agent && email.from) {
      // Sender + recency with no status / 3-day cap — a hint for the reviewer only.
      const guess = await prisma.ticket.findFirst({
        where: {
          workspaceId: connection.workspaceId,
          origin: TICKET_ORIGIN.TICKETPULSE,
          requester: { is: { email: { equals: String(email.from), mode: 'insensitive' } } },
        },
        orderBy: { updatedAt: 'desc' },
        select: { id: true, subject: true },
      }).catch(() => null);
      // A vendor's newest ticket is not a guess for a different invoice (11 Nov 2026:
      // two rental invoices were offered the ticket of a third).
      bestGuessTicketId = guess && !longNumbersDiffer(email.subject, guess.subject) ? guess.id : null;
    }
    try {
      const { default: holdService } = await import('./mailboxHoldService.js');
      if (typeof holdService?.holdMessage !== 'function') throw new Error('mailboxHoldService.holdMessage not available');
      const held = await holdService.holdMessage(connection, email, {
        reason,
        bestGuessTicketId,
        candidates,
        decision,
      });
      this._rememberHeld(email.internetMessageId);
      logger.info(`Mailbox ingest held "${email.subject}" from ${email.from} (${reason}, rule ${intake.decision.rule}, hold ${held?.id ?? '?'})`);
      return 'held';
    } catch (err) {
      logger.warn(`Mailbox ingest: hold queue unavailable (${err.message}) — ${policy === 'create' ? 'creating (policy=create)' : 'skipping'} "${email.subject}" from ${email.from} [${reason}]`);
      if (policy === 'create') {
        return this._createWithCap(connection, email, { ...intake, kind: 'fresh', decision: { rule: `${intake.decision.rule}:hold_unavailable`, details: intake.decision.details } }, senderCreates);
      }
      this._rememberHeld(email.internetMessageId);
      return 'skipped';
    }
  }

  /**
   * @param {object} [options]
   * @param {string} [options.subject] subject to use for rungs 2/3 (prefix-stripped for agent mail)
   * @param {string|null} [options.recencySender] address for rung 4; null/'' skips rung 4 entirely
   * @param {boolean} [options.strict] references only (28 Nov 2026, mail sent from the
   *   mailbox itself): rungs 1–2 (our stored Message-IDs, plus-address, TP-n in the
   *   subject). Never the FreshService number rungs, the sender's recent tickets or the
   *   subject's words.
   */
  async matchEmailToTicket(workspaceId, email, mailboxAddress = null, {
    subject: subjectOverride, recencySender, helpdesk = false, asOf = null, strict = false,
  } = {}) {
    // `asOf` (dry runs only): judge the mail as of its arrival, ignoring tickets created after it.
    const before = asOf ? { createdAt: { lt: new Date(asOf) } } : {};
    // 1. Threading headers ↔ our stored Message-IDs
    const refs = referencedMessageIds(email);
    if (refs.length > 0) {
      const entry = await prisma.ticketThreadEntry.findFirst({
        where: { workspaceId, emailMessageId: { in: refs } },
        select: { ticketId: true },
        orderBy: { id: 'desc' },
      });
      if (entry) {
        const ticket = await prisma.ticket.findUnique({ where: { id: entry.ticketId } });
        if (ticket) return { ticket, via: 'threading_headers' };
      }
    }

    // 1b. Workflow/lifecycle emails (ticket.created acks — the highest-volume
    // lane) have NO thread entry: their outbound Message-ID lives only in
    // notification_deliveries — provider_message_id (Graph lane) and, since
    // RL-5, message_id (the RFC Message-ID the SendGrid lane generates).
    // Match the same angle-bracketed ids there (plus the bare form, in case
    // a lane stores the id without brackets). One OR query; before the RL-5
    // column exists the Prisma client rejects `messageId` and we fall back
    // to the provider_message_id-only shape.
    if (refs.length > 0) {
      const bare = refs.map((r) => r.replace(/^<|>$/g, ''));
      const ids = [...new Set([...refs, ...bare])];
      const delivery = await this._findDeliveryByMessageIds(workspaceId, ids);
      if (delivery?.ticketId) {
        const ticket = await prisma.ticket.findUnique({ where: { id: delivery.ticketId } });
        if (ticket) return { ticket, via: 'notification_delivery' };
      }
      // 1c. A workflow mail sent through SendGrid (QA 11-09 #3): the reply's
      // In-Reply-To is SendGrid's own `<x-message-id@geopod-ismtpd-N>`, and the
      // delivery stores only the x-message-id. Match on the local part. A reply
      // matched here is recorded on the ticket but never reopens it.
      const locals = referenceLocalParts(refs);
      if (locals.length) {
        const sent = await Promise.resolve()
          .then(() => prisma.notificationDelivery.findFirst({
            where: { workspaceId, providerMessageId: { in: locals } },
            select: { ticketId: true },
            orderBy: { id: 'desc' },
          }))
          .catch((err) => { logger.warn(`rung 1c lookup failed (non-fatal): ${err.message}`); return null; });
        if (sent?.ticketId) {
          const ticket = await Promise.resolve().then(() => prisma.ticket.findUnique({ where: { id: sent.ticketId } })).catch(() => null);
          if (ticket && Number(ticket.workspaceId) === Number(workspaceId)) return { ticket, via: 'workflow_mail_ref' };
        }
      }
    }

    // 1.5 Plus-address tag on the recipient (`mailbox+tp1042@…`, our Reply-To)
    for (const nativeNumber of plusAddressTicketNumbers(email, mailboxAddress)) {
      const ticket = await prisma.ticket.findFirst({
        where: { workspaceId, nativeNumber, origin: TICKET_ORIGIN.TICKETPULSE },
      });
      if (ticket) return { ticket, via: 'plus_address' };
    }
    // 1.5b FS-born via `mailbox+fs<n>@` — the requester answered a reply Ticket Pulse
    // mailed on a FreshService ticket (17 Sep 2026); FreshService never saw this mail.
    for (const fsNumber of plusAddressFsTicketNumbers(email, mailboxAddress)) {
      const ticket = await prisma.ticket.findFirst({
        // FreshService switch: an adopted ticket keeps its FS number as a
        // tombstone, and replies to mail sent before adoption still carry it.
        where: {
          workspaceId,
          freshserviceTicketId: BigInt(fsNumber),
          OR: [{ origin: TICKET_ORIGIN.FRESHSERVICE }, { mirrorState: 'adopted' }],
        },
      });
      if (ticket) return { ticket, via: 'plus_address_fs' };
    }

    const subject = String(subjectOverride !== undefined && subjectOverride !== null ? subjectOverride : (email.subject || ''));

    // 2. TP-born ref in subject
    const tpMatch = subject.match(/\bTP-(\d{3,})\b/i);
    if (tpMatch) {
      const ticket = await prisma.ticket.findFirst({
        where: { workspaceId, nativeNumber: Number(tpMatch[1]), origin: TICKET_ORIGIN.TICKETPULSE },
      });
      if (ticket) return { ticket, via: 'tp_ref' };
    }
    if (strict) return null;

    // 3. FreshService ref in the subject. Skip ONLY when FreshService itself
    // receives this mail (its helpdesk address is among the recipients);
    // otherwise the mail answered something Ticket Pulse sent and we own it
    // (#242611, 23 Sep 2026 — a week of replies to approval mails were dropped
    // here because "FS receives this mail itself" was assumed, not checked).
    // 12 Oct 2026: every shape FreshService mail carries ([INC-n], [#SR-n], [#n]), and the ticket
    // of ANY origin: FreshService mails the requester about the copy of a Ticket Pulse ticket too
    // (its 'Received' e-mail), and the answer carries only the FreshService number.
    // 6 Nov 2026: plus this workspace's own FreshService prefix ([CASE-n] in Accounting), and only
    // this workspace's — vendors put their own "CASE-249123" in subjects too.
    const extraPrefixes = await import('./fsTicketPrefixService.js')
      .then(({ fsTicketPrefixes }) => fsTicketPrefixes(workspaceId))
      .catch(() => []);
    const legacy = subject.match(/(?:\[?#|Ticket\s*#?)(\d{4,})\]?/i);
    const fsNumbers = [...new Set([...freshserviceTicketNumbers(subject, { extraPrefixes }), ...(legacy ? [Number(legacy[1])] : [])])].slice(0, 5);
    if (fsNumbers.length) {
      const found = [];
      for (const n of fsNumbers) {
        let row = await prisma.ticket.findFirst({ where: { workspaceId, freshserviceTicketId: BigInt(n), ...before } });
        if (row && helpdesk) row = await this._followMerge(row);
        if (row && !found.some((f) => f.id === row.id)) found.push(row);
      }
      if (found.length && helpdesk) {
        const gone = found.find((f) => ['Deleted', 'Spam'].includes(f.status));
        if (gone) {
          // The number names a ticket that was deleted or marked spam: a person decides.
          return {
            hold: true, reason: 'unknown_reference', rule: 'fs_ref_deleted_ticket', bestGuessTicketId: gone.id,
            candidates: [{ id: gone.id, displayRef: ticketDisplayRef(gone), subject: gone.subject, updatedAt: gone.updatedAt }],
          };
        }
        if (found.length === 1 && endedLongAgo(found[0]) && !agentIntake.looksLikeReply(email).strongEvidence.length) {
          // A fresh mail that only MENTIONS a ticket closed long ago is a new request, linked to it.
          return { relatedTicketId: found[0].id, via: 'fs_ref_old_closed' };
        }
      }
      if (found.length) {
        if (await fsTakesThisMail(workspaceId, email, found.length === 1 ? found[0] : null)) return { skip: true, reason: 'freshservice_ref', ticketId: found[0].id };
        if (found.length === 1) return { ticket: found[0], via: 'fs_ref_subject' };
        // Two different tickets named in one subject and no reply header settled it: a person decides.
        return {
          hold: true, reason: 'ambiguous_ticket', rule: 'fs_ref_two_tickets', bestGuessTicketId: found[0].id,
          candidates: found.map((c) => ({ id: c.id, displayRef: ticketDisplayRef(c), subject: c.subject, updatedAt: c.updatedAt })),
        };
      }
    }

    // 4. Sender + recency against open TP-born tickets (open = Open/Pending-
    // BASE names from the workspace registry, so a reply still threads onto a
    // ticket parked in a custom open status — Phase 8b). The address is the
    // caller's choice: the sender for requester mail, the quoted original
    // sender / external recipient for agent mail, never the agent (FW-2).
    const sender = recencySender === undefined ? String(email.from || '') : String(recencySender || '');
    if (!sender) return null;
    // Helpdesk mailbox (12 Oct 2026): this rung is OFF. 28% of IT's new mail comes from someone
    // who already has an open ticket; a mail with no reference is a new ticket there, and ticket
    // grouping judges whether it is the same request.
    const recent = helpdesk ? null : await prisma.ticket.findFirst({
      where: {
        workspaceId,
        origin: TICKET_ORIGIN.TICKETPULSE,
        status: { in: await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']) },
        // 30 days (was 3 — a Monday reply to a Thursday ticket made a duplicate).
        updatedAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
        requester: { is: { email: { equals: sender, mode: 'insensitive' } } },
      },
      orderBy: { updatedAt: 'desc' },
    });
    // 18 Dec 2026 (Vahid, TP-16857): a system sender (coreshack@) filed every new HASP and every
    // overdue reminder onto whichever of its tickets was open. Mail with no reference counts as a
    // reply here only when it looks like one (RE:/FW:, reply headers, a ticket mention in its head)
    // or carries this ticket's own subject; a new subject from the same sender is a new request.
    if (recent && !looksLikeSameConversation(email, recent)) {
      logger.info(`Mailbox ingest: "${email.subject}" from ${sender} has an open ticket ${ticketDisplayRef(recent)} but a new subject and no reply signs — not filed there`);
      return null;
    }
    if (recent) return { ticket: recent, via: 'sender_recency' };

    // 5. FreshService-born, last resort (23 Sep 2026): the sender is the
    // ticket's requester, a Cc participant or wrote on its thread in the last
    // 30 days, the normalised subject is the ticket's, the ticket is open and
    // was touched in 30 days. Exactly one → thread it (FS write-back follows);
    // more than one → HOLD with the candidates, never guess.
    // Helpdesk mailbox: only for mail that IS a reply (headers or Re:), and for both origins;
    // a fresh mail with a familiar subject (a repeating alert) is a new ticket for grouping to fold.
    const replyLike = helpdesk ? agentIntake.looksLikeReply(email).strongEvidence.length > 0 : true;
    const normalized = replyLike ? normalizeSubjectForMatch(subject) : null;
    if (normalized) {
      const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      // Promise-wrapped so a partial mock or a missing column degrades to "no candidates".
      const rows = await Promise.resolve().then(async () => prisma.ticket.findMany({
        where: {
          workspaceId,
          ...(helpdesk ? {} : { origin: TICKET_ORIGIN.FRESHSERVICE }),
          ...before,
          status: { in: await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']) },
          updatedAt: { gte: since },
          OR: [
            { requester: { is: { email: { equals: sender, mode: 'insensitive' } } } },
            { ccEmails: { has: sender.toLowerCase() } },
            { threadEntries: { some: { actorEmail: { equals: sender, mode: 'insensitive' }, occurredAt: { gte: since } } } },
          ],
        },
        orderBy: { updatedAt: 'desc' },
        take: 25,
      })).then((r) => (Array.isArray(r) ? r : [])).catch((err) => { logger.warn(`rung 5 lookup failed (non-fatal): ${err.message}`); return []; });
      const candidates = rows.filter((r) => normalizeSubjectForMatch(r.subject) === normalized).slice(0, 3);
      if (candidates.length === 1) return { ticket: candidates[0], via: 'fs_subject_sender' };
      if (candidates.length > 1) {
        return {
          hold: true,
          reason: 'ambiguous_ticket',
          rule: 'fs_subject_sender_ambiguous',
          bestGuessTicketId: candidates[0].id,
          candidates: candidates.map((c) => ({ id: c.id, displayRef: ticketDisplayRef(c), subject: c.subject, updatedAt: c.updatedAt })),
        };
      }
    }

    return null;
  }

  /**
   * Re-check an inbox window (23 Sep 2026): skipped mail was never recorded,
   * so running the window through the ladder again picks up exactly what was
   * dropped — everything that WAS ingested or held dedupes on its Message-ID.
   * dryRun reports what each message WOULD do and writes nothing.
   */
  async recheckInbox(connection, { since, until = null, folder = 'inbox', dryRun = true, top = 250, asOfArrival = false } = {}) {
    const sinceDate = since instanceof Date ? since : new Date(since);
    if (Number.isNaN(sinceDate.getTime())) throw Object.assign(new Error('since must be a date'), { statusCode: 400 });
    const untilDate = until ? (until instanceof Date ? until : new Date(until)) : null;
    if (untilDate && Number.isNaN(untilDate.getTime())) throw Object.assign(new Error('until must be a date'), { statusCode: 400 });
    const junk = folder === 'junkemail';
    connection = await this._withAliases(connection);
    // 4.4.41: with `until` (or for Junk) the whole window is read, oldest first. Without it,
    // the newest `top` since `since` (the old behaviour, which can't reach back past a busy day).
    let emails;
    let truncated = false;
    if (untilDate || junk) {
      const got = await graphMailClient.getFolderMessagesInWindow(connection.address, { folder: junk ? 'junkemail' : 'inbox', since: sinceDate, until: untilDate, max: 2000 });
      emails = got.emails;
      truncated = got.truncated;
    } else {
      emails = await graphMailClient.getInboxMessagesForIngest(connection.address, sinceDate, Math.min(Math.max(Number(top) || 250, 1), 500));
    }
    const results = [];
    const senderCreates = new Map();
    for (const email of emails) {
      const base = { subject: email.subject, from: email.from, receivedAt: email.receivedAt || null, internetMessageId: email.internetMessageId || null };
      try {
        if (await this._alreadyIngested(connection, email.internetMessageId)) { results.push({ ...base, outcome: 'already_ingested' }); continue; }
        if (junk) {
          // Junk is never filed on its own: a person looks at it in Mail review (2 Dec 2026,
          // a vendor's "Updated Banking Details" form sat in Junk unseen).
          if (await this._heldRowExists(connection, email)) { results.push({ ...base, outcome: 'already_held' }); continue; }
          if (dryRun) { results.push({ ...base, outcome: 'would_hold', reason: 'junk_folder' }); continue; }
          // Straight to the hold queue: never the "create when the queue is down" fallback.
          const { default: holdService } = await import('./mailboxHoldService.js');
          await holdService.holdMessage(connection, email, { reason: 'junk_folder', decision: { rule: 'junk_folder', details: { folder: 'Junk Email' } } });
          this._rememberHeld(email.internetMessageId);
          results.push({ ...base, outcome: 'held', reason: 'junk_folder' });
          continue;
        }
        if (!dryRun) {
          const outcome = await this.ingestSingleMessage(connection, email, senderCreates);
          results.push({ ...base, outcome });
          continue;
        }
        const helpdesk = isHelpdeskMailbox(connection);
        const loopReason = looksLikeLoopMail(email, connection.address, { helpdesk });
        if (loopReason === 'self_send' && await selfSendReplyFilingEnabled(connection.workspaceId)) {
          // What _selfSentReply would do: the same checks, nothing written.
          const gate = await this._selfSentGate(connection, email, { helpdesk });
          if (gate.ticket) results.push({ ...base, outcome: 'reply', via: gate.via, ticketId: gate.ticket.id, ticket: ticketDisplayRef(gate.ticket), teamMailbox: connection.address });
          else if (gate.seen) results.push({ ...base, outcome: 'already_ingested' });
          else results.push({ ...base, outcome: 'skipped', reason: 'self_send', why: gate.skip, ...(gate.details?.proof ? { proof: gate.details.proof } : {}) });
          continue;
        }
        const selfSent = loopReason === 'self_send' || loopReason === 'missing_sender' ? null
          : ((await this._provenOwnMail(email, await this._allOwnAddresses(connection))) ? 'self_send' : null);
        if (selfSent || loopReason) { results.push({ ...base, outcome: 'skipped', reason: selfSent || loopReason }); continue; }
        const meeting = judgeMeetingMail(email);
        if (meeting?.action === 'skip') { results.push({ ...base, outcome: 'skipped', reason: 'meeting_invite', meeting: meeting.reason }); continue; }
        const agent = await agentIntake.resolveAgentSender(connection.workspaceId, email.from);
        const ctx = agent ? await agentIntake.prepareAgentContext(connection, email, agent) : null;
        const match = await this.matchEmailToTicket(connection.workspaceId, email, connection.address, {
          subject: ctx ? ctx.subjectForMatch : undefined,
          recencySender: ctx ? ctx.recencySender : email.from,
          helpdesk,
          asOf: asOfArrival && email.receivedAt ? email.receivedAt : null,
        });
        if (match?.skip) results.push({ ...base, outcome: 'skipped', reason: match.reason, ticketId: match.ticketId || null });
        else if (match?.hold) results.push({ ...base, outcome: 'held', reason: match.reason, candidates: match.candidates });
        else if (match?.ticket) results.push({ ...base, outcome: 'reply', via: match.via, ticketId: match.ticket.id, ticket: ticketDisplayRef(match.ticket), agent: agent ? agent.email : null });
        else {
          const reply = agentIntake.looksLikeReply(email);
          results.push({ ...base, outcome: reply.strongEvidence.length ? 'would_hold_or_create' : 'would_create', evidence: reply.evidence, bodyRefs: reply.bodyRefs });
        }
      } catch (err) {
        results.push({ ...base, outcome: 'error', error: err.message });
      }
    }
    const counts = {};
    for (const r of results) counts[r.outcome] = (counts[r.outcome] || 0) + 1;
    return { scanned: emails.length, since: sinceDate.toISOString(), until: untilDate ? untilDate.toISOString() : null, folder: junk ? 'junkemail' : 'inbox', truncated, dryRun: Boolean(dryRun), counts, results };
  }

  /** Rung 1b lookup — OR over provider_message_id + message_id, falling back pre-RL-5. */
  /**
   * QA 11-12 #2: is an e-mail a workflow sent anywhere in this reply's thread
   * (In-Reply-To or References)? A reply-all to someone's answer to a workflow
   * mail still carries the workflow mail in References. Returns { name } of the
   * newest such workflow, or null. Best-effort: a failed read is "no".
   */
  async _workflowMailInThread(workspaceId, email) {
    const refs = referencedMessageIds(email);
    if (!refs.length) return null;
    const bare = refs.map((r) => r.replace(/^<|>$/g, ''));
    const ids = [...new Set([...refs, ...bare])];
    const locals = referenceLocalParts(refs);
    const row = await Promise.resolve()
      .then(() => prisma.notificationDelivery.findFirst({
        where: {
          workspaceId,
          workflowRunId: { not: null },
          OR: [{ providerMessageId: { in: [...ids, ...locals] } }, { messageId: { in: ids } }],
        },
        select: { workflowRun: { select: { workflow: { select: { name: true } } } } },
        orderBy: { id: 'desc' },
      }))
      .catch((err) => { logger.debug(`workflow-mail thread lookup failed (non-fatal): ${err.message?.split('\n')[0]}`); return null; });
    return row ? { name: row.workflowRun?.workflow?.name || null } : null;
  }

  async _findDeliveryByMessageIds(workspaceId, ids) {
    const select = { select: { ticketId: true }, orderBy: { id: 'desc' } };
    try {
      return await prisma.notificationDelivery.findFirst({
        where: { workspaceId, OR: [{ providerMessageId: { in: ids } }, { messageId: { in: ids } }] },
        ...select,
      });
    } catch (err) {
      logger.debug(`rung 1b: message_id column unavailable (${err.message?.split('\n')[0]}) — provider_message_id only`);
      return prisma.notificationDelivery.findFirst({
        where: { workspaceId, providerMessageId: { in: ids } },
        ...select,
      });
    }
  }

  /**
   * Pull the email's file attachments into Blob storage, linked to the ticket
   * (and thread entry when given). Returns a notice string for anything that
   * could not be captured.
   */
  /**
   * Pictures pasted into the mail body (helpdesk mailbox, 12 Oct 2026). The HTML points at them
   * by `cid:`, which only the sender's mail client can resolve, so they showed as broken images;
   * and a mail whose only attachments were inline could report "no attachments" and lose them.
   * Each one becomes an attachment with a name of its own, and the body keeps "[Image: name]"
   * where it was. The ticket page shows the picture there, small, and opens it on a click
   * (components/tickets/InlineImageBody.jsx; until 13 Oct 2026 only replies did, as a link, and
   * the description showed the bare text). Pictures under 8 KB are signature logos: since
   * 8 Dec 2026 they stay in place, embedded (data:, data-tp-logo), at most 4 / 40 KB a mail;
   * tracking dots are dropped. Returns null when the body has none.
   *
   * 13 Dec 2026: the size the writer drew each picture at (the tag's style / width / height, or
   * Word's VML shape) is returned as `sizes` ({ "<lower-cased name>": { w, h } }, CSS px) and
   * stored in the entry's raw_payload.inlineSizes, so a reply's quoted history draws a
   * signature logo at its signature size, not its natural one (inlinePictureSize.js).
   */
  async _inlineImages(connection, email, html) {
    if (typeof html !== 'string' || !/\bsrc\s*=\s*["']\s*cid:/i.test(html)) return null;
    try {
      const fetched = await graphMailClient.getMessageAttachments(connection.address, email.id);
      const byCid = new Map((fetched.files || []).filter((f) => f.contentId).map((f) => [String(f.contentId).toLowerCase(), f]));
      let used = 0;
      let logos = 0;
      let logoBytes = 0;
      const vml = vmlShapeSizes(html);
      const sizes = {};
      const out = html.replace(/<img\b[^>]*?\bsrc\s*=\s*(["'])\s*cid:([^"']+)\1[^>]*>/gi, (match, _q, cid) => {
        const file = byCid.get(String(cid).trim().toLowerCase());
        if (!file) return '';
        const bytes = file.sizeBytes || file.buffer?.length || 0;
        if (!file.inlineName && bytes < INLINE_MIN_BYTES) {
          // A signature logo stays in the message; it is not a file anyone sent.
          file.inlineDropped = true;
          if (isTrackingDot(match, bytes) || !file.buffer?.length || !LOGO_TYPES.test(file.contentType || '')
            || logos >= LOGO_MAX || logoBytes + bytes > LOGO_BUDGET_BYTES) return '';
          logos += 1;
          logoBytes += bytes;
          const dataUri = `data:${String(file.contentType).toLowerCase()};base64,${Buffer.from(file.buffer).toString('base64')}`;
          return match.replace(/\bsrc\s*=\s*(["'])\s*cid:[^"']+\1/i, `src="${dataUri}" data-tp-logo="1"`);
        }
        if (!file.inlineName) {
          if (used >= INLINE_MAX) { file.inlineDropped = true; return ''; }
          used += 1;
          const base = String(file.name || 'image.png').replace(/[^\w.-]+/g, '-').slice(-60);
          file.inlineName = `picture-${used}-${String(email.id || '').replace(/[^A-Za-z0-9]/g, '').slice(-6) || 'mail'}-${base}`;
        }
        const key = file.inlineName.toLowerCase();
        if (!sizes[key]) {
          const size = displaySizeOf(match, { vml, cid });
          if (size) sizes[key] = size;
        }
        return `<p><em>[Image: ${file.inlineName}]</em></p>`;
      });
      return { html: out, fetched, sizes };
    } catch (err) {
      logger.warn(`Inline pictures not resolved for "${email.subject}" (non-fatal): ${err.message}`);
      return null;
    }
  }

  async _captureAttachments(connection, email, ticket, threadEntryId = null, prefetched = null, stored = null) {
    // 2 Dec 2026 (TP-11478, Sandman invoice): a message read a second after it arrived can
    // still say hasAttachments=false while Exchange finishes the file, so the flag is not
    // trusted any more. Without it, only real (non-inline) files are kept.
    const flagged = Boolean(email.hasAttachments || prefetched);
    try {
      const { default: attachmentService } = await import('./attachmentService.js');
      if (!attachmentService.isConfigured()) {
        return flagged ? '\n\n[This email had attachments — attachment storage is not configured, view the original in the mailbox.]' : '';
      }
      const got = prefetched || await graphMailClient.getMessageAttachments(connection.address, email.id);
      if (!got) return '';
      const { files: all, skipped = [] } = got;
      if (!flagged && got.error) return '';
      if (got.error) {
        // The list itself could not be read: say so on the ticket instead of filing it bare.
        await this._noteAttachmentsNotSaved(connection, email, ticket, [{ name: 'the attachments', reason: 'capture_failed' }]);
        return '\n\n[This email had attachments — they could not be imported. View the original in the mailbox.]';
      }
      // With the body's pictures resolved: keep real files and the pictures the body shows; an
      // inline part the body never points at (or a dropped logo) is not an attachment anyone sent.
      // 16 Nov 2026 (FS #251107, TP-11488): the e-mail's own inline flag decides, not the
      // content id. Outlook gives every attachment a content id, so a 278 KB invoice PDF
      // (isInline false) was read as an unused inline picture and dropped since 4.2.56.
      const files = prefetched
        ? (all || []).filter((f) => (f.isInline === true ? Boolean(f.inlineName) : true))
        : (flagged ? all : (all || []).filter((f) => f.isInline !== true));
      if (!flagged && !files.length && !(skipped || []).length) return '';
      // 4.4.08: how many documents this mail carried (a subject's invoice number
      // belongs to one of them). Only body pictures (`inlineName`) count as inline:
      // Apple Mail flags attached PDFs inline too.
      const naming = await import('./attachmentNamingRules.js').catch(() => null);
      const documentCount = naming
        ? files.filter((f) => naming.isNameableDocument({ fileName: f.inlineName || f.name, contentType: f.contentType, isInline: Boolean(f.inlineName) })).length
        : null;
      for (const file of files) {
        await attachmentService.upload({
          workspaceId: ticket.workspaceId,
          ticketId: ticket.id,
          threadEntryId,
          fileName: file.inlineName || file.name,
          contentType: file.contentType,
          buffer: file.buffer,
          uploadedBy: email.from,
          source: 'email',
        }).then((row) => {
          if (row?.id && Array.isArray(stored)) stored.push(row.id);
          // 4.4.08: vendor display names, in the background (the workspace switch is read there).
          if (row?.id) {
            import('./attachmentNamingService.js')
              .then(({ queueEmailAttachment }) => queueEmailAttachment(row, { email, isInline: Boolean(file.inlineName), documentCount }))
              .catch(() => {});
          }
        }).catch((err) => {
          skipped.push({ name: file.name, reason: err.message });
        });
      }
      if (skipped.length > 0) {
        await this._noteAttachmentsNotSaved(connection, email, ticket, skipped);
        return `\n\n[${skipped.length} attachment(s) could not be imported: ${skipped.map((s) => s.name).join(', ')}]`;
      }
      return '';
    } catch (err) {
      logger.warn(`Email attachment capture failed (non-fatal): ${err.message}`);
      if (!flagged) return '';
      await this._noteAttachmentsNotSaved(connection, email, ticket, [{ name: 'the attachments', reason: 'capture_failed' }]).catch(() => {});
      return '\n\n[This email had attachments — they could not be imported. View the original in the mailbox.]';
    }
  }

  /**
   * Is this sender the REQUESTER on this particular ticket? Agents raise and
   * are named on tickets too, and on their own ticket they are the customer.
   * Compared on the address, which is what the mail actually carries.
   */
  /**
   * QA 10-30 #7: Alex Delegate wrote to it@ from Pat Manager's mailbox
   * as his delegate. Exchange puts Pat in From and Alex in Sender; we read only
   * From, so Pat became the requester of a mail he never wrote. When the two
   * differ, the Sender is who wrote it: they become `from` (requester, reply
   * author) and the person it was sent for is kept as `onBehalfOf` (Cc'd on a
   * new ticket, and still recognised as the requester on a reply).
   * Left as it was when the mail was sent for one of our own mailboxes, or by an
   * agent of this workspace (an agent acting for someone keeps today's path).
   */
  async _creditTheWriter(connection, email) {
    const from = String(email?.from || '').trim().toLowerCase();
    const sender = String(email?.sender || '').trim().toLowerCase();
    if (!from || !sender || from === sender) return email;
    // A delegate writes from inside the same organisation. A Sender on another
    // domain is a mailing service's relay or bounce address (9 Nov 2026: a hotel's
    // invoice arrived with Sender "<name>=<hotel domain>@<relay>", which became the
    // requester and failed as an invalid address): From stays the requester. So
    // does any Sender that is not a usable address. The workspace's own company
    // domains count as one organisation.
    if (!isValidEmailAddress(sender)) return email;
    const domainOf = (a) => a.slice(a.lastIndexOf('@') + 1);
    if (domainOf(from) !== domainOf(sender)) {
      const internal = await Promise.resolve()
        .then(() => prisma.workspace.findUnique({ where: { id: connection.workspaceId }, select: { internalDomains: true } }))
        .then((ws) => (Array.isArray(ws?.internalDomains) ? ws.internalDomains : []).map((d) => String(d).trim().toLowerCase()).filter(Boolean))
        .catch(() => []);
      const isInternal = (domain) => internal.some((d) => domain === d || domain.endsWith(`.${d}`));
      if (!isInternal(domainOf(from)) || !isInternal(domainOf(sender))) return email;
    }
    const local = (a) => a.replace(/\+[^@]*@/, '@');
    const mailbox = String(connection?.address || '').trim().toLowerCase();
    if (local(from) === mailbox || local(sender) === mailbox) return email;
    // Sent "as" the mailbox's public address by a person (11 Nov 2026): the
    // shared address is never the requester or the author; the writer is.
    const own = ownAddresses(connection);
    if (isOwnAddress(from, own) && !isOwnAddress(sender, own)) {
      logger.info(`Mailbox ingest: "${email.subject}" was sent by ${sender} as ${from}, another address of this mailbox; ${sender} is credited as the writer`);
      return { ...email, from: email.sender, fromName: email.senderName || '', sentAs: { email: email.from, name: email.fromName || null } };
    }
    const ownMailbox = await Promise.resolve()
      .then(() => prisma.mailboxConnection.findFirst({
        where: { OR: [local(from), local(sender)].map((address) => ({ address: { equals: address, mode: 'insensitive' } })) },
        select: { id: true },
      }))
      .catch(() => null);
    if (ownMailbox) return email;
    const senderIsAgent = await Promise.resolve()
      .then(() => agentIntake.resolveAgentSender(connection.workspaceId, sender))
      .catch(() => null);
    if (senderIsAgent) return email;
    logger.info(`Mailbox ingest: "${email.subject}" was sent by ${sender} on behalf of ${from}; ${sender} is credited as the writer`);
    return {
      ...email,
      from: email.sender,
      fromName: email.senderName || '',
      onBehalfOf: { email: email.from, name: email.fromName || null },
    };
  }

  /**
   * The partner team (an enabled hand-over row in Team forwards, DS hand-over
   * Nov 2026) whose address sent this mail — From, or the mailbox it was sent
   * on behalf of — or null. Never throws.
   *
   * Without `ticket` (new mail) only the team's SHARED address counts. With
   * the ticket the mail threads onto (DS hand-over relay, Dec 2026), a team
   * member's own address counts too, but only when that ticket is handed over
   * to the member's team (teamForwardService.partnerForTicketAddress).
   */
  async _partnerTeamFor(workspaceId, email, ticket = null) {
    try {
      const { default: teamForwardService } = await import('./teamForwardService.js');
      const lookup = (address) => (ticket
        ? teamForwardService.partnerForTicketAddress(workspaceId, ticket, address)
        : teamForwardService.partnerForAddress(workspaceId, address));
      return (await lookup(email?.from))
        || (email?.onBehalfOf?.email ? await lookup(email.onBehalfOf.email) : null)
        || null;
    } catch (err) {
      logger.warn(`Partner-team check skipped for mail from ${email?.from} (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * DS hand-over relay (Dec 2026), part D: a reply on a ticket handed over to a
   * team that went to that team too — its shared address or one of its
   * members' own addresses on To or Cc. That is the partner's conversation
   * with IT still copied (a reply-all), not a new question for IT.
   * Returns { team, matched: [addresses] } or null. Never throws.
   */
  async _partnerCopiedOn(ticket, email) {
    try {
      const { default: teamForwardService } = await import('./teamForwardService.js');
      const team = await teamForwardService.handoverTeamForTicket(ticket.workspaceId, ticket);
      if (!team) return null;
      const teamAddresses = new Set([team.email, ...(Array.isArray(team.memberEmails) ? team.memberEmails : [])]
        .map((a) => String(a || '').trim().toLowerCase()).filter(Boolean));
      const sentTo = [...extractAddresses(email?.to), ...extractAddresses(email?.cc)]
        .map((a) => String(a || '').trim().toLowerCase());
      const matched = [...new Set(sentTo.filter((a) => teamAddresses.has(a)))];
      return matched.length ? { team, matched } : null;
    } catch (err) {
      logger.warn(`Partner-copied check skipped for mail from ${email?.from} on ticket ${ticket?.id} (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * DS hand-over follow-ups (Nov 2026): a partner team's reply on a handed-over
   * ticket was just filed as a note; tell the agent who handed it over, unless
   * the mail is automatic — the loop check without its self-sender rule
   * (auto-reply subjects, Auto-Submitted, Precedence bulk/list/junk, daemon and
   * no-reply senders) or a help desk's own acknowledgement (utils/helpdeskAck).
   * Never throws.
   */
  async _tellHanderOfPartnerReply(ticket, entry, email, team, { writtenHtml = null, writtenText = null, requesterName = null } = {}) {
    try {
      // What they wrote, as plain text: the text body, else the HTML flattened.
      const plainMail = Boolean(email?.bodyText && String(email.bodyText).trim());
      const text = plainMail || !writtenHtml ? (writtenText || '') : htmlToText(writtenHtml);
      let automatic = looksLikeLoopMail(email || {}, null)
        || (looksLikeHelpdeskAck({ subject: email?.subject, text, ticketSubject: ticket?.subject }) ? 'helpdesk_ack' : null);
      if (!automatic) {
        // The workspace's own machine-sender list (Settings) counts too.
        const { machineSenderMatch } = await import('./machineSenderService.js');
        const listed = await machineSenderMatch(ticket.workspaceId, email?.from).catch(() => null);
        if (listed) automatic = 'machine_sender';
      }
      const { notifyHanderOfPartnerReply } = await import('./handOverReplyNoticeService.js');
      return await notifyHanderOfPartnerReply({
        ticket, entry, email, team, text, automatic, ...(requesterName ? { requesterName } : {}),
      });
    } catch (err) {
      logger.warn(`${ticketDisplayRef(ticket)}: hand-over reply notice skipped (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * Did this mail go to someone in the ticket's conversation: its requester or
   * anyone on its "Also for" (ccEmails), on To, Cc or Bcc (any +tag)? true / false,
   * or null when none of them is known. The same rule whether or not the
   * requester is unattended: public when those people are on it. Never throws.
   */
  async _conversationAddressed(ticket, email) {
    let requester = String(ticket?.requester?.email || '').trim().toLowerCase();
    if (!requester && ticket?.requesterId) {
      requester = await Promise.resolve()
        .then(() => prisma.requester.findUnique({ where: { id: ticket.requesterId }, select: { email: true } }))
        .then((r) => String(r?.email || '').trim().toLowerCase())
        .catch(() => '');
    }
    const people = [requester, ...(Array.isArray(ticket?.ccEmails) ? ticket.ccEmails : [])]
      .map((a) => String(a || '').trim().toLowerCase())
      .filter((a) => a.includes('@'));
    if (!people.length) return null;
    const sentTo = [...extractAddresses(email?.to), ...extractAddresses(email?.cc), ...extractAddresses(email?.bcc)];
    return sentTo.some((a) => isOwnAddress(a, people));
  }

  async _senderIsTicketRequester(ticket, fromAddress) {
    const from = String(fromAddress || '').trim().toLowerCase();
    if (!from || !ticket?.requesterId) return false;
    try {
      const requester = await prisma.requester.findUnique({
        where: { id: ticket.requesterId },
        select: { email: true },
      });
      const email = String(requester?.email || '').trim().toLowerCase();
      return Boolean(email) && email === from;
    } catch (err) {
      // Never lose a reply over an identity lookup — fall back to the
      // workspace-level answer, which is the pre-09-11 behaviour.
      logger.warn(`Requester identity check failed (non-fatal): ${err.message}`);
      return false;
    }
  }

  /**
   * A matched inbound message becomes a thread entry. Three shapes:
   *  • requester reply (default)      — authorType requester, incoming.
   *  • agent forward onto a ticket    — authorType agent (the forwarder),
   *    incoming (the content is the requester's), rawPayload.forwarded.
   *  • agent reply from Outlook with the mailbox in Cc — authorType agent,
   *    NOT incoming (already delivered by Outlook → deliveryState external,
   *    never re-sent), no reply_received event; it fires
   *    ticket.public_reply_added marked alreadyDelivered (4.3.49).
   *  • the team mailbox's own reply from Outlook (`mailboxAgent`, 28 Nov 2026)
   *    — the agent path above with the mailbox as author (no technician):
   *    rawPayload.teamMailbox, first response, the FreshService side as for an
   *    agent reply (FS-born: a private note), and NO event at all: nothing is
   *    sent, nothing reopens, no "Requester replied".
   */
  async ingestReply(connection, ticket, email, via, {
    agent: givenAgent = null, ctx = null, keepClosed: addQuietly = false, keptClosedBy = null, mailboxAgent = null,
    // Mail thread gaps review (12 Dec 2026):
    //   quiet        a cascade follower: stored as usual, but no event, no "added without
    //                reopening" line, no watcher or agent copy (the cascade fires ONE
    //                reply_received at the end, emitCascadeReply); a closed ticket's
    //                FreshService side gets a note, so it cannot reopen there either.
    //   skipCcMerge  filed by a conversation link only: nobody new joins "Also for".
    //   privateNote  an agents-only mail: a private note, never a public reply.
    quiet = false, skipCcMerge = false, privateNote = false,
  } = {}) {
    connection = await this._withAliases(connection);
    const now = new Date();
    const recipients = emailRecipients(email);
    // The team mailbox as author: its name and address, no technician id.
    const teamMailbox = mailboxAgent?.email
      ? { address: String(mailboxAgent.address || mailboxAgent.email).toLowerCase(), name: mailboxAgent.name || mailboxAgent.email }
      : null;
    const resolvedAgent = teamMailbox ? { id: null, name: teamMailbox.name, email: teamMailbox.address } : givenAgent;
    // QA 11-09 #3: an answer to a workflow mail (a project manager replying to
    // "BST completion") goes into the conversation as an incoming reply. It is
    // not an Outlook copy of an agent's reply to the requester.
    const workflowRef = !teamMailbox && via === 'workflow_mail_ref';
    // MEGA 11-14 (A1): a reply to a workflow mail is a reply like any other —
    // the workflows decide whether it reopens (with event.replyToWorkflowEmail).
    // Only Mail review's explicit "add without reopening" keeps a closed
    // ticket closed here, and fires no "Requester replied".
    const closedOnArrival = await this._isClosedOrResolved(ticket);
    const keepClosed = addQuietly === true && closedOnArrival;
    const isForward = !workflowRef && Boolean(resolvedAgent && ctx?.parsed?.isForward && ctx?.originalOk);
    // FR 09-11 #1: identity is per TICKET, not per workspace. Someone who is an
    // agent elsewhere can be the REQUESTER on this ticket — QA's own tester is
    // both, which is exactly how this surfaced — and their reply is a requester
    // reply. resolveAgentSender runs BEFORE the matching ladder, so it cannot
    // know whose ticket this is; correct it now that we do.
    // Forwards are deliberately untouched: forwarding is an agent action
    // whoever does it, and the content belongs to the original sender.
    // The team mailbox never writes as the requester, even on a ticket filed for it.
    const senderIsRequester = !isForward && !teamMailbox
      && (await this._senderIsTicketRequester(ticket, email.from)
        || (email.onBehalfOf?.email ? await this._senderIsTicketRequester(ticket, email.onBehalfOf.email) : false));
    const agent = senderIsRequester ? null : resolvedAgent;
    const isAgentReply = Boolean(agent && !isForward && !workflowRef);
    // The team mailbox's mail that went to nobody in the ticket's conversation (not
    // the requester, nobody on its "Also for"; a colleague answered on the thread) is
    // filed for the team only: private, and not a first response.
    // An agents-only mail released by a cascade (privateNote) is filed the same way: for the team.
    const teamOnly = privateNote === true || (teamMailbox ? (await this._conversationAddressed(ticket, email)) === false : false);
    // "Send on behalf of": a person (Sender) wrote it from the mailbox (From). The
    // mailbox stays the sender; the person is named on the label.
    const writerAddress = String(email.sender || '').trim().toLowerCase();
    const writer = teamMailbox && writerAddress && writerAddress !== teamMailbox.address && !ownAddresses(connection).includes(writerAddress)
      ? { email: writerAddress, name: String(email.senderName || '').trim() || null }
      : null;
    // "Requester replied" (and its reopen workflow) is for the requester side only.
    const requesterSide = !isAgentReply && !(workflowRef && agent);
    // DS hand-over (Nov 2026): a reply from a partner team's address (another
    // team's help desk, e.g. its "received, your reference is …" mail) on a
    // ticket handed over to a team is filed as an internal note ("Reply from
    // <team>"). The ticket stays closed: no "Requester replied" fires, so no
    // reopen workflow can run, and the FreshService side gets a note, not an
    // incoming reply. On a ticket never handed over (the team's own request to
    // IT), the team's reply is a requester reply like anyone's (review, 28 Nov).
    // DS hand-over relay (Dec 2026): a team member writing from their own
    // address counts as the team here too (only on a ticket handed over to that
    // team), unless they are this ticket's requester (their own request).
    let partnerTeam = requesterSide && !keepClosed && ticket.handedOverTo
      ? await this._partnerTeamFor(connection.workspaceId ?? ticket.workspaceId, email, ticket)
      : null;
    if (partnerTeam?.matchedBy === 'member' && senderIsRequester) partnerTeam = null;
    const partnerNote = Boolean(partnerTeam);
    // Part D: anyone's reply-all on a handed-over, closed ticket that still went
    // to the partner team (its address or a member's on To/Cc) is the partner's
    // conversation with IT copied: an internal note, no "Requester replied", no
    // reopen. A reply to IT alone flows exactly as before.
    const partnerCopied = !partnerNote && requesterSide && !keepClosed && !isForward && ticket.handedOverTo && closedOnArrival
      ? await this._partnerCopiedOn(ticket, email)
      : null;
    // Either way the mail belongs to the partner's side of the conversation.
    const partnerSide = partnerNote || Boolean(partnerCopied);
    const copiedPrefix = partnerCopied ? `Reply on the ${partnerCopied.team.label} conversation (IT copied):` : null;
    // FreshService switch (25 Nov 2026): a reply that threads onto imported
    // history (an FS-born ticket in an Off workspace) adopts the ticket first;
    // from here on it is a normal Ticket Pulse reply (and reopens as TP rules
    // say). Adoption itself reopens nothing. A failed adoption never loses the
    // reply: it is still stored, and nothing is written to FreshService.
    if (ticket.origin === TICKET_ORIGIN.FRESHSERVICE && await isFreshServiceOff(ticket.workspaceId ?? connection.workspaceId)) {
      try {
        const { default: fsAdoptionService } = await import('./fsAdoptionService.js');
        ticket = await fsAdoptionService.adoptTicket(ticket.id, ticket.workspaceId ?? connection.workspaceId, {
          actorEmail: requesterSide ? null : (agent?.email || null),
          reason: requesterSide ? 'requester_reply' : 'agent',
        });
      } catch (err) {
        logger.warn(`Reply onto imported ticket ${ticket.id}: adoption failed, stored without it (non-fatal): ${err.message}`);
      }
    }
    // G2: a requester reply on a ticket that is closed when it lands is written
    // to the FreshService side only AFTER the workflows ran — as a note while
    // the ticket stays closed, as an incoming reply once it reopened — so
    // FreshService can never undo a "stays closed". Open tickets: as before.
    // A quiet (cascade) follower runs no workflow of its own: its FreshService side is
    // written now, as a note while the ticket is closed.
    const copyAfterWorkflows = !quiet && requesterSide && !keepClosed && !partnerSide && closedOnArrival;
    const quietClosed = quiet === true && closedOnArrival;
    const forwardedMeta = isForward ? this._forwardedMeta(agent, email, ctx.parsed, { sliced: false }) : null;
    // Helpdesk mailbox: pictures pasted into the reply, resolved on what the person wrote (not on the quoted thread).
    const writtenHtml = stripQuotedHtml(email.bodyHtml);
    const inline = isHelpdeskMailbox(connection) ? await this._inlineImages(connection, email, writtenHtml) : null;
    // Inline answers (20 Nov 2026): the whole mail is kept beside what the person wrote,
    // and answers typed inside the quote of our message are lifted out. Never fails ingest.
    const original = await this._originalAndInlineAnswers(ticket, email, writtenHtml, {
      detect: requesterSide && !isForward && !workflowRef,
    });
    // Entities decoded once (Dec 2026): a mail's text part can carry &quot; codes.
    const writtenText = stripQuotedText(decodeEntities(email.bodyText || email.bodyPreview || null));
    // Searchable (and readable by the AI helpers) through body_text. HTML mail only:
    // a plain-text entry shows its body_text, and the pairs have their own section.
    const answersText = original.answers && /<[a-z][^>]*>/i.test(String((inline ? inline.html : writtenHtml) || ''))
      ? inlineAnswersText(original.answers)
      : '';
    const storedText = answersText ? `${writtenText || ''}\n\n${answersText}`.trim() : writtenText;
    const basePayload = {
      ...(recipients || {}),
      // The mailbox and Outlook conversation it came in on (mail thread gaps, Dec 2026).
      ...mailThreadPayload(connection, email),
      ...(isAgentReply ? { deliveryState: 'external', agentIntake: { kind: teamMailbox ? 'team_mailbox_reply' : 'agent_reply_email', technicianId: agent.id, via } } : {}),
      // "Sent from <address> in Outlook" on the thread.
      ...(teamMailbox ? { teamMailbox: { address: teamMailbox.address, name: teamMailbox.name, sentFrom: 'outlook', ...(teamOnly ? { notToRequester: true } : {}), ...(writer ? { writer } : {}) } } : {}),
      ...(forwardedMeta ? { forwarded: forwardedMeta } : {}),
      ...(email.onBehalfOf ? { onBehalfOf: email.onBehalfOf } : {}),
      // The FreshService copy gets this as a note, not an incoming reply, so
      // FreshService cannot reopen the copy (and the reconcile carry it back).
      ...(keepClosed || partnerSide || quietClosed ? { keepClosed: true } : {}),
      ...(privateNote ? { agentsOnly: true } : {}),
      ...(partnerNote ? {
        partnerReply: {
          teamForwardId: partnerTeam.id, teamLabel: partnerTeam.label, from: String(email.from || '').toLowerCase(), ...(partnerTeam.matchedBy === 'member' ? { member: true } : {}),
        },
      } : {}),
      ...(partnerCopied ? { partnerCopied: { teamForwardId: partnerCopied.team.id, teamLabel: partnerCopied.team.label, matched: partnerCopied.matched } } : {}),
      // The size the writer drew each pasted picture at (13 Dec 2026), for the reply e-mails.
      // Always present (even {}) once the pictures were read: it marks the entry as recorded,
      // so a picture without a size is drawn at its natural width, not guessed at.
      ...(inline ? { inlineSizes: inline.sizes || {} } : {}),
    };
    // Part D's note says what it is above what they wrote.
    const copiedText = (text) => (copiedPrefix ? `${copiedPrefix}\n\n${text || ''}`.trim() : text);
    const copiedHtml = (html) => (copiedPrefix && html
      ? `<p><em>${copiedPrefix.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]))}</em></p>${html}`
      : html);
    const rawPayload = { ...original.raw, ...basePayload };
    const noFsCopy = ticket.mirrorState === 'adopted' || await isFreshServiceOff(ticket.workspaceId ?? connection.workspaceId);
    const entryData = {
      ticketId: ticket.id,
      workspaceId: ticket.workspaceId,
      externalEntryId: `graph-${email.id}`,
      source: 'email_inbound',
      eventType: 'reply',
      actorName: agent ? agent.name : (email.fromName || email.from),
      actorEmail: agent ? agent.email : email.from,
      authorType: agent ? 'agent' : 'requester',
      incoming: !isAgentReply,
      // A partner team's reply is for the team, never part of the requester's conversation.
      isPrivate: partnerSide || teamOnly,
      visibility: partnerSide || teamOnly ? 'private' : 'public',
      ...(partnerNote ? { title: `Reply from ${partnerTeam.label}` } : {}),
      // Store what the person WROTE, not their client's copy of our thread
      // (FR 09-10). Outbound replies now quote the whole conversation; left
      // unstripped, each round trip would fold another copy back in.
      bodyHtml: copiedHtml(inline ? inline.html : writtenHtml),
      bodyText: copiedText(storedText),
      content: copiedText(storedText),
      occurredAt: email.receivedAt || now,
      emailMessageId: email.internetMessageId,
      // Requester replies belong on the FreshService side too: the TP-born fallback
      // copy via the mirror queue, an FS-born ticket via the direct write-back below.
      // No FreshService side ('none'): an adopted ticket (its FS id is a
      // tombstone) or an Off workspace — never a stuck "waiting to copy".
      mirrorState: noFsCopy ? 'none' : 'pending',
      // Who else the sender addressed (QA 08-05 #3) — FS conversation shape.
      ...(Object.keys(rawPayload).length ? { rawPayload } : {}),
    };
    // Exactly today's entry, for the one retry when the additions are refused (21 Nov 2026).
    const hasAdditions = Object.keys(original.raw).length > 0 || storedText !== writtenText;
    let plainData = null;
    if (hasAdditions) {
      plainData = { ...entryData, bodyText: copiedText(writtenText), content: copiedText(writtenText) };
      delete plainData.rawPayload;
      if (Object.keys(basePayload).length) plainData.rawPayload = basePayload;
    }
    const { entry, withAdditions } = await this._createReplyEntry(entryData, plainData);
    // The original e-mail goes to its own table, never into raw_payload (thread reads load that).
    if (withAdditions && original.original) await this._storeOriginal(entry, original.original);

    const attachmentNotice = await this._captureAttachments(connection, email, ticket, entry.id, inline?.fetched || null);
    if (attachmentNotice) {
      await prisma.ticketThreadEntry.update({
        where: { id: entry.id },
        data: {
          bodyText: (entry.bodyText || '') + attachmentNotice,
          content: (entry.content || '') + attachmentNotice,
        },
      }).catch(() => {});
    }

    // Inbound Cc merge (MB-1d): whoever the requester looped in mid-thread
    // keeps receiving agent replies. TP-born only — FS-born ccEmails are
    // FreshService-owned. Non-fatal: a merge failure never loses the reply.
    // A partner team's reply adds nobody to the ticket's "Also for".
    // Mail filed by a conversation link only, or an agents-only note, adds nobody (review, 12 Dec 2026).
    const ccMerge = ticket.origin === TICKET_ORIGIN.TICKETPULSE && !partnerSide && !skipCcMerge && !privateNote
      ? await this._mergeReplyCc(connection, ticket, email).catch((err) => {
        logger.warn(`Inbound Cc merge failed for ${ticketDisplayRef(ticket)} (non-fatal): ${err.message}`);
        return null;
      })
      : null;
    const ccAdded = Boolean(ccMerge?.added?.length);

    await prisma.ticket.update({
      where: { id: ticket.id },
      data: {
        updatedAt: now,
        lastRealActivityAt: now,
        // The FS fallback copy carries ccEmails as cc_emails — same mirror
        // churn the manual "Also for" editor triggers.
        // A workspace with no FreshService link keeps 'none' (QA 11-24 #4).
        // FreshService switch: an adopted ticket keeps 'adopted' and an Off
        // workspace never flips to 'pending' (noFsCopy) — the state is left as it is.
        ...(ccAdded ? { ccEmails: ccMerge.next, ...(noFsCopy ? {} : { mirrorState: ticket.mirrorState === 'none' ? 'none' : 'pending' }) } : {}),
      },
    });
    // QA 11-12 #2: workflows can ask "does this reply answer a workflow e-mail?"
    // (also kept on the reply's history row for the editor's "try it on a past reply").
    const wfMail = requesterSide && !keepClosed && !partnerSide && !workflowRef ? await this._workflowMailInThread(connection.workspaceId, email) : null;
    const replyToWorkflowEmail = workflowRef || Boolean(wfMail);
    // Hand-back (8 Dec 2026): the hand-over still in effect when this reply
    // ARRIVED. A reopen clears the marker inside its own status write, so the
    // follow-up after the workflows reads it from here (handBackService).
    const handOverAtArrival = requesterSide && !keepClosed && !partnerSide && !isForward && closedOnArrival && String(ticket.handedOverTo || '').trim()
      ? {
        to: String(ticket.handedOverTo).trim(),
        by: ticket.handedOverBy || null,
        at: ticket.handedOverAt ? new Date(ticket.handedOverAt).toISOString() : null,
      }
      : null;
    await ticketActivityRepository.create({
      ticketId: ticket.id,
      activityType: isAgentReply ? 'agent_reply' : 'requester_reply',
      performedBy: agent ? agent.name : (email.fromName || email.from),
      performedAt: now,
      details: {
        via,
        emailMessageId: email.internetMessageId,
        source: 'email_inbound',
        entryId: entry.id,
        ...(requesterSide ? { replyToWorkflowEmail } : {}),
        ...(handOverAtArrival ? { handOverAtArrival } : {}),
        ...(keepClosed || partnerSide ? { keptClosed: true } : {}),
        ...(partnerNote ? { partnerReply: { teamForwardId: partnerTeam.id, teamLabel: partnerTeam.label } } : {}),
        ...(partnerCopied ? { partnerCopied: { teamForwardId: partnerCopied.team.id, teamLabel: partnerCopied.team.label } } : {}),
        ...(isAgentReply ? { deliveryState: 'external', technicianId: agent.id, actorEmail: agent.email } : {}),
        ...(teamMailbox ? { teamMailbox: teamMailbox.address } : {}),
        ...(isForward ? {
          forwardedBy: agent.email, forwardedByTechnicianId: agent.id, originalFrom: forwardedMeta.originalFrom, originalDate: forwardedMeta.originalDate,
        } : {}),
      },
    }).catch(() => {});
    if (ccAdded) {
      // Same audit shape the manual Cc editor writes (ticketService
      // updateTicket → _audit 'cc_changed' {from, to}) so the activity
      // timeline renders "additional requesters changed" for both paths.
      await ticketActivityRepository.create({
        ticketId: ticket.id,
        activityType: 'cc_changed',
        performedBy: SYSTEM_ACTOR.name,
        performedAt: now,
        details: {
          source: 'email_inbound',
          actorEmail: SYSTEM_ACTOR.email,
          from: ccMerge.previous,
          to: ccMerge.next,
          added: ccMerge.added,
          ...(ccMerge.dropped.length ? { droppedOverCap: ccMerge.dropped } : {}),
          via: 'inbound_reply',
          replyFrom: email.from,
          entryId: entry.id,
        },
      }).catch(() => {});
    }

    // QA 11-05 #1: an agent's reply from Outlook IS the first response when
    // nothing answered before it — the same stamp the in-app reply sets.
    if (isAgentReply && !teamOnly) await this._stampAgentFirstResponse(ticket, entry, email, agent, now);

    if (!copyAfterWorkflows) await this._writeReplyCopy(ticket, entry, email, { isAgentReply, agent, keepClosed: keepClosed || partnerSide || quietClosed, ccAdded });

    // Workflow trigger: "Requester replied" (drives the reopen workflow). An
    // agent's own Outlook reply is not a requester reply. Mail review's "add
    // without reopening" fires nothing that could reopen the ticket (and the
    // ticket's history says who chose that).
    if (quiet) {
      // A cascade follower (review I4, 12 Dec 2026): the cascade fires ONE event at the end.
      logger.info(`${ticketDisplayRef(ticket)}: ${email.from}'s mail added with the rest of its conversation (no event of its own)`);
    } else if (partnerNote) {
      // DS hand-over: the other team's mail is on the ticket as a note; nothing
      // that could reopen it or acknowledge it runs (no "Requester replied").
      logger.info(`${ticketDisplayRef(ticket)}: reply from ${email.from} (${partnerTeam.label}) filed as an internal note; the ${ticket.status} ticket stays ${ticket.status}`);
      // A person's reply (not an automatic one) is e-mailed to the agent who
      // handed the ticket over, so a "this is not ours" does not sit unseen.
      await this._tellHanderOfPartnerReply(ticket, entry, email, partnerTeam, { writtenHtml, writtenText });
    } else if (partnerCopied) {
      // Part D (DS hand-over relay): a reply-all that still went to the partner
      // team. On the ticket as a note; no "Requester replied", so no reopen. A
      // Cc'd colleague's reply-all stays a silent note; the REQUESTER's is also
      // e-mailed to the agent who handed the ticket over (review, 6 Dec 2026),
      // so a "still broken" never sits unseen.
      logger.info(`${ticketDisplayRef(ticket)} (ticket ${ticket.id}): reply from ${email.from} copied ${partnerCopied.matched.join(', ')} (${partnerCopied.team.label}) — filed as an internal note, reason partner_conversation_copied; the ${ticket.status} ticket stays ${ticket.status}`);
      if (senderIsRequester) {
        const requesterName = String(email.fromName || ticket.requester?.name || email.from || 'The requester').trim();
        await this._tellHanderOfPartnerReply(ticket, entry, email, partnerCopied.team, { writtenHtml, writtenText, requesterName });
      }
    } else if (requesterSide) {
      if (keepClosed) {
        logger.info(`${ticketDisplayRef(ticket)}: reply from ${email.from} added without reopening; the ${ticket.status} ticket stays ${ticket.status}`);
        try {
          const { default: replyReopen, WHY_LINES } = await import('./requesterReplyReopenService.js');
          await replyReopen.writeQuietLine(ticket, {
            text: WHY_LINES.mail_review({ person: keptClosedBy || 'a person in Mail review' }),
            cause: 'mail_review', replyEntryId: entry.id, stamp: `reply:${entry.id}`,
          });
        } catch (err) {
          logger.warn(`"Added without reopening" line not written for ${ticketDisplayRef(ticket)} (non-fatal): ${err.message}`);
        }
      } else {
        try {
          const { default: lifecycle } = await import('./ticketLifecycleNotificationService.js');
          await lifecycle.emitTicketEvent('ticket.reply_received', ticket.id, {
            source: 'email_inbound',
            dedupeStamp: `reply:${entry.id}`,
            extra: {
              entryId: entry.id,
              from: isForward ? forwardedMeta.originalFrom : email.from,
              ...(email.fromName ? { fromName: email.fromName } : {}),
              ...(email.onBehalfOf?.email ? { onBehalfOf: email.onBehalfOf.email } : {}),
              via,
              replyToWorkflowEmail,
              ...(wfMail?.name ? { replyToWorkflow: wfMail.name } : {}),
              ...(handOverAtArrival ? { handOverAtArrival } : {}),
              ...(isForward ? { forwardedBy: agent.email } : {}),
            },
          });
        } catch (err) {
          logger.warn(`reply_received workflow dispatch failed (non-fatal): ${err.message}`);
        }
      }
      // G2: the ticket was closed when the reply landed — the workflows have
      // run; write the FreshService side by what they left (never skipped).
      if (copyAfterWorkflows) {
        const stillClosed = await Promise.resolve()
          .then(() => prisma.ticket.findUnique({ where: { id: ticket.id }, select: { id: true, workspaceId: true, status: true } }))
          .then((row) => this._isClosedOrResolved(row || ticket))
          .catch(() => true);
        await this._writeReplyCopy(ticket, entry, email, { isAgentReply, agent, keepClosed: stillClosed, ccAdded });
      }

      // Category/group watchers who opted into requester replies (fire-and-forget).
      try {
        const { default: watcherNotificationService } = await import('./watcherNotificationService.js');
        watcherNotificationService.notify('requester_reply', ticket.id, {
          entryPreview: entry.bodyText || entry.content || null,
          entryId: entry.id ?? null,
        }).catch(() => {});
      } catch { /* non-fatal */ }

      // The agent's inbox copy (17 Sep 2026): replies used to reach every
      // agent through the it@ group mailbox; the workspace mailbox is read by
      // Ticket Pulse alone, so the assigned agent gets the answer mailed.
      if (!isForward) {
        try {
          const { copyAgentsOnRequesterReply } = await import('./requesterReplyCopyService.js');
          await copyAgentsOnRequesterReply(ticket, entry, { fromEmail: email.from, fromName: email.fromName || null });
        } catch { /* non-fatal */ }
      }
    } else if (teamMailbox) {
      // The team mailbox's reply from Outlook (28 Nov 2026): already delivered, and
      // no workflow runs on it, so nothing is mailed again and nothing changes the
      // ticket's status. The thread entry and the first-response stamp are all.
      logger.info(`${ticketDisplayRef(ticket)}: reply sent from ${teamMailbox.address} in Outlook filed as the team's reply; the ${ticket.status} ticket stays ${ticket.status}`);
    } else if (isAgentReply) {
      // QA 11-05b #3 (product decision): an agent's Outlook reply is "Agent replied to
      // requester", like an in-app reply — once per entry, marked as already
      // delivered by Outlook so nothing sends the reply itself again.
      await this._emitAgentOutlookReply(ticket, entry, agent, via);
    }

    try {
      sseManager.broadcast('ticket-change', {
        action: 'reply',
        workspaceId: ticket.workspaceId,
        ticketId: ticket.id,
        origin: ticket.origin,
        displayRef: ticketDisplayRef(ticket),
        incoming: !isAgentReply,
        entryId: entry.id,
      }, ticket.workspaceId);
    } catch { /* non-fatal */ }

    logger.info(`Inbound email matched ${ticketDisplayRef(ticket)} via ${via} (from ${email.from}${agent ? `, agent ${agent.id}${isForward ? ' forward' : ' reply'}` : ''})`);
    return entry;
  }

  /**
   * The ONE "Requester replied" for a cascade (review I4, 12 Dec 2026): the
   * followers were added quietly; the newest requester-side one fires the event
   * the ordinary path would have fired (so the workspace's reopen workflow and
   * acknowledgements run once), with every released entry id in `extra`, then
   * the watchers and the assigned agent's copy, once. Never throws.
   */
  async emitCascadeReply(ticket, entry, email, { via = 'held_cascade', releasedEntryIds = [] } = {}) {
    if (!ticket?.id || !entry?.id) return false;
    try {
      // Review N4: the same facts a header match gives its "Requester replied": does the
      // mail answer a workflow e-mail (In-Reply-To / References), and the hand-over in
      // effect while the ticket is closed (the followers were added quietly, so the ticket
      // is still as it was when they arrived).
      const wfMail = await this._workflowMailInThread(ticket.workspaceId, email || {});
      const closed = await this._isClosedOrResolved(ticket).catch(() => false);
      const handOverAtArrival = closed && String(ticket.handedOverTo || '').trim()
        ? { to: String(ticket.handedOverTo).trim(), by: ticket.handedOverBy || null, at: ticket.handedOverAt ? new Date(ticket.handedOverAt).toISOString() : null }
        : null;
      const { default: lifecycle } = await import('./ticketLifecycleNotificationService.js');
      await lifecycle.emitTicketEvent('ticket.reply_received', ticket.id, {
        source: 'email_inbound',
        dedupeStamp: `reply:${entry.id}`,
        extra: {
          entryId: entry.id,
          from: email?.from || entry.actorEmail || null,
          ...(email?.fromName ? { fromName: email.fromName } : {}),
          ...(email?.onBehalfOf?.email ? { onBehalfOf: email.onBehalfOf.email } : {}),
          via,
          cascade: true,
          releasedEntryIds: [...new Set((releasedEntryIds || []).filter(Boolean))],
          replyToWorkflowEmail: Boolean(wfMail),
          ...(wfMail?.name ? { replyToWorkflow: wfMail.name } : {}),
          ...(handOverAtArrival ? { handOverAtArrival } : {}),
        },
      });
    } catch (err) {
      logger.warn(`reply_received for a released conversation on ${ticketDisplayRef(ticket)} not dispatched (non-fatal): ${err.message}`);
      return false;
    }
    try {
      const { default: watcherNotificationService } = await import('./watcherNotificationService.js');
      watcherNotificationService.notify('requester_reply', ticket.id, { entryPreview: entry.bodyText || entry.content || null, entryId: entry.id ?? null }).catch(() => {});
    } catch { /* non-fatal */ }
    try {
      const { copyAgentsOnRequesterReply } = await import('./requesterReplyCopyService.js');
      await copyAgentsOnRequesterReply(ticket, entry, { fromEmail: email?.from || entry.actorEmail || null, fromName: email?.fromName || null });
    } catch { /* non-fatal */ }
    return true;
  }

  /**
   * First response from Outlook (QA 11-05 #1, TP-11358: answered in 47 min,
   * `first_public_agent_reply_at` stayed null). What the in-app reply does on
   * a person's first public reply (ticketService._addThreadEntry), here for an
   * agent's own Outlook reply that came back through the mailbox:
   *  - `firstPublicAgentReplyAt` = when Outlook delivered it (`receivedAt`,
   *    never in the future, never before the ticket existed), set only while
   *    empty — a conditional update, so a later reply never moves it;
   *  - the agent takes the reply ownership (a staged Auto-help answer nobody
   *    sent is set aside, as for an in-app reply).
   * Both origins: FS-born tickets read the same field (the FS sync only ever
   * sets it, never clears it). Nothing is re-sent and no reply_received
   * fires; "Agent replied to requester" fires separately since 4.3.49
   * (_emitAgentOutlookReply).
   * Never throws — the reply is stored either way.
   */
  async _stampAgentFirstResponse(ticket, entry, email, agent, now = new Date()) {
    if (ticket?.firstPublicAgentReplyAt) return false;
    const received = email?.receivedAt ? new Date(email.receivedAt) : null;
    let at = received && Number.isFinite(received.getTime()) && received <= now ? received : now;
    const created = ticket?.createdAt ? new Date(ticket.createdAt) : null;
    if (created && Number.isFinite(created.getTime()) && at < created) at = created;
    let stamped = false;
    try {
      const res = await prisma.ticket.updateMany({
        where: { id: ticket.id, firstPublicAgentReplyAt: null },
        data: { firstPublicAgentReplyAt: at },
      });
      stamped = Boolean(res?.count);
      if (stamped) logger.info(`${ticketDisplayRef(ticket)}: first response from ${agent?.email || 'an agent'}'s Outlook reply at ${at.toISOString()}`);
    } catch (err) {
      logger.warn(`First response not stamped on ${ticketDisplayRef(ticket)} (non-fatal): ${err.message}`);
    }
    if (ticket.replyOwner !== 'agent') {
      try {
        const { claimForAgentReply } = await import('./autoHelpReplyOwner.js');
        await claimForAgentReply(ticket.id, { entryId: entry?.id ?? null, actor: agent ? { name: agent.name, email: agent.email } : null });
      } catch { /* bookkeeping only */ }
    }
    return stamped;
  }

  /**
   * "Agent replied to requester" for an agent's own Outlook reply (QA 11-05b
   * #3). The same event and payload the in-app reply fires
   * (ticketService._addThreadEntry), plus:
   *  - `dedupeStamp: reply:<entryId>` — the in-app stamp shape, so one entry
   *    fires once however often the dispatch is retried (the mail itself is
   *    ingested once: _alreadyIngested on its Internet message id);
   *  - `via: 'outlook'`, `alreadyDelivered: true` — Outlook already delivered
   *    the reply; a workflow step that would mail its text to the requester
   *    again is skipped (notificationWorkflowEngine.repeatsDeliveredReply);
   *  - `byEmail` / `actorTechnicianId` — the agent, so the Teams teammate
   *    update never pings them about their own reply.
   * The FreshService sync never fires this event (only ticket.reply_received,
   * for requester replies), so an FS-born ticket cannot get it twice when the
   * sync later reads the note we wrote back. Never fires reply_received.
   * Never throws.
   */
  async _emitAgentOutlookReply(ticket, entry, agent, matchedVia = null) {
    try {
      const { default: lifecycle } = await import('./ticketLifecycleNotificationService.js');
      const bodyText = String(entry?.bodyText || entry?.content || '').slice(0, 20000);
      // No `source`: the in-app reply's default, so webhook subscribers (Simorgh,
      // ContinuIT) get a payload identical to an in-app reply apart from extra.
      await lifecycle.emitTicketEvent('ticket.public_reply_added', ticket.id, {
        dedupeStamp: `reply:${entry.id}`,
        extra: {
          entryId: entry.id,
          byEmail: agent?.email || null,
          actorTechnicianId: agent?.id ?? null,
          ref: ticketDisplayRef(ticket),
          author: entry.actorName,
          authorType: entry.authorType || 'agent',
          isPrivate: false,
          stage: null,
          agent: null,
          bodyText,
          occurredAt: new Date(entry.occurredAt || Date.now()).toISOString(),
          via: 'outlook',
          alreadyDelivered: true,
          ...(matchedVia ? { matchedVia } : {}),
        },
      });
      return true;
    } catch (err) {
      logger.warn(`public_reply_added for the Outlook reply on ${ticketDisplayRef(ticket)} not dispatched (non-fatal): ${err.message}`);
      return false;
    }
  }

  /**
   * The FreshService side of an inbound reply. TP-born: the fallback copy via
   * the mirror queue — `keepClosed` stamps the entry so the copy gets a note,
   * not an incoming reply FreshService would reopen on. FS-born: the direct
   * write-back (_writeReplyToFreshService), the same rule. Never throws.
   */
  /**
   * The message a reply answers (inline answers, 20 Nov 2026): our entry whose
   * Message-ID is in In-Reply-To (then References), else the latest public agent
   * reply on the ticket before this mail. Never throws; null when none.
   */
  async _repliedToEntry(ticket, email) {
    const select = { id: true, bodyHtml: true, bodyText: true, content: true, rawPayload: true, authorType: true };
    const own = { ticketId: ticket.id, incoming: false, isPrivate: false };
    const byIds = (ids) => (ids.length
      ? Promise.resolve()
        .then(() => prisma.ticketThreadEntry.findFirst({ where: { ...own, emailMessageId: { in: ids } }, orderBy: { occurredAt: 'desc' }, select }))
        .catch(() => null)
      : Promise.resolve(null));
    const direct = String(email.inReplyTo || '').match(/<[^<>\s]+>/)?.[0] || null;
    const hit = (direct ? await byIds([direct]) : null) || await byIds(referencedMessageIds(email));
    if (hit && (hit.bodyHtml || hit.bodyText || hit.content)) return { entry: hit, via: 'message_id' };
    const received = new Date(email.receivedAt || Date.now());
    const before = Number.isFinite(received.getTime()) ? received : new Date();
    const rows = await Promise.resolve()
      .then(() => prisma.ticketThreadEntry.findMany({
        where: { ...own, eventType: { in: ['reply', 'public_reply'] }, occurredAt: { lte: before } },
        orderBy: { occurredAt: 'desc' },
        take: 10,
        select,
      }))
      .catch(() => []);
    const last = (Array.isArray(rows) ? rows : [])
      .find((r) => r && r.authorType !== 'requester' && r.authorType !== 'system' && (r.bodyHtml || r.bodyText || r.content));
    return last ? { entry: last, via: 'latest_agent_reply' } : null;
  }

  /**
   * Inline answers (20 Nov 2026). When the quote stripper cut something, the
   * whole mail (size-capped) is returned as `original` for the side table
   * ticket_thread_entry_originals (21 Nov: never in raw_payload, which every
   * thread read loads) and the entry is marked rawPayload.hasOriginalEmail;
   * shown only behind "View the original e-mail". For a requester reply, the
   * quote is compared with the message it answers and the answers typed inside
   * it become rawPayload.inlineAnswers. Nothing is added when nothing was cut,
   * and any error falls back to today's behaviour.
   * Returns { raw, answers, original: { html, text, truncated } | null }.
   */
  async _originalAndInlineAnswers(ticket, email, writtenHtml, { detect = false } = {}) {
    const out = { raw: {}, answers: null, original: null };
    try {
      const fullHtml = email.bodyHtml ? String(email.bodyHtml) : null;
      const fullText = !fullHtml && email.bodyText ? String(email.bodyText) : null;
      const htmlCut = Boolean(fullHtml) && fullHtml.trim() !== String(writtenHtml || '').trim();
      const textCut = Boolean(fullText) && fullText.trim() !== String(stripQuotedText(fullText) || '').trim();
      if (!htmlCut && !textCut) return out;
      const capped = capFullBody(htmlCut ? fullHtml : fullText);
      out.original = { html: htmlCut ? capped.html : null, text: htmlCut ? null : capped.html, truncated: capped.truncated };
      out.raw = { hasOriginalEmail: true };
      if (!detect) return out;
      const replied = await this._repliedToEntry(ticket, email);
      if (!replied) {
        logger.debug?.(`Inline answers on ${ticketDisplayRef(ticket)}: no message to compare with`);
        return out;
      }
      const sent = replied.entry;
      const result = detectInlineAnswers({
        replyHtml: htmlCut ? fullHtml : null,
        replyText: htmlCut ? null : fullText,
        sentHtml: sent.bodyHtml || null,
        sentText: sent.bodyHtml ? null : (sent.bodyText || sent.content || ''),
        sentSignatureText: sent.rawPayload?.sentSignature?.text || null,
      });
      if (result.result === 'found' && result.answers.length) {
        out.answers = result.answers;
        out.raw.inlineAnswers = result.answers;
        out.raw.inlineAnswersFrom = { entryId: sent.id ?? null, via: replied.via };
        logger.info(`Inline answers on ${ticketDisplayRef(ticket)}: ${result.answers.length} found in the quote of entry ${sent.id} (${replied.via})`);
      } else {
        logger.debug?.(`Inline answers on ${ticketDisplayRef(ticket)}: ${result.result}${result.reason ? ` (${result.reason})` : ''}`);
      }
    } catch (err) {
      logger.warn(`Inline answers skipped on ${ticketDisplayRef(ticket)} (non-fatal): ${err.message}`);
      out.answers = null;
      delete out.raw.inlineAnswers;
      delete out.raw.inlineAnswersFrom;
    }
    return out;
  }

  /**
   * The reply's thread entry. If the create fails with the inline-answer
   * additions (21 Nov 2026: a payload Postgres refuses must never lose the
   * reply on every retry), it is created once more exactly as before them.
   * Returns { entry, withAdditions }.
   */
  async _createReplyEntry(data, plainData) {
    try {
      return { entry: await prisma.ticketThreadEntry.create({ data }), withAdditions: true };
    } catch (err) {
      if (!plainData) throw err;
      logger.warn(`Reply entry create failed with the inline-answer additions; retrying without them: ${err.message}`);
      return { entry: await prisma.ticketThreadEntry.create({ data: plainData }), withAdditions: false };
    }
  }

  /**
   * Store the original e-mail beside the entry (ticket_thread_entry_originals).
   * Never throws: on failure (a missing table included) the entry loses its
   * hasOriginalEmail mark, so the page never offers an original that is not there.
   */
  async _storeOriginal(entry, original) {
    try {
      await prisma.ticketThreadEntryOriginal.create({
        data: { entryId: entry.id, workspaceId: entry.workspaceId, html: original.html, text: original.text, truncated: original.truncated === true },
      });
      return true;
    } catch (err) {
      logger.warn(`Original e-mail not kept for thread entry ${entry?.id} (non-fatal): ${err.message}`);
      const rawPayload = { ...(entry.rawPayload && typeof entry.rawPayload === 'object' ? entry.rawPayload : {}) };
      delete rawPayload.hasOriginalEmail;
      await Promise.resolve()
        .then(() => prisma.ticketThreadEntry.update({ where: { id: entry.id }, data: { rawPayload } }))
        .catch(() => {});
      entry.rawPayload = rawPayload;
      return false;
    }
  }

  async _writeReplyCopy(ticket, entry, email, { isAgentReply = false, agent = null, keepClosed = false, ccAdded = false } = {}) {
    // FreshService switch: an adopted ticket is never copied anywhere, and an
    // Off workspace has no FreshService side (the entry was stored as 'none').
    if (ticket?.mirrorState === 'adopted') return;
    if (await isFreshServiceOff(ticket?.workspaceId)) return;
    try {
      if (ticket.origin === TICKET_ORIGIN.TICKETPULSE) {
        if (keepClosed && entry.rawPayload?.keepClosed !== true) {
          const rawPayload = { ...(entry.rawPayload && typeof entry.rawPayload === 'object' ? entry.rawPayload : {}), keepClosed: true };
          await Promise.resolve().then(() => prisma.ticketThreadEntry.update({ where: { id: entry.id }, data: { rawPayload } })).catch(() => {});
          entry.rawPayload = rawPayload;
        }
        await mirrorService.enqueueThreadEntry(ticket.workspaceId, ticket.id, entry.id);
        if (ccAdded) await mirrorService.enqueueFieldSync?.(ticket.workspaceId, ticket.id)?.catch?.(() => {});
      } else if (ticket.freshserviceTicketId) {
        // FS-born (17 Sep 2026): this mail answered something Ticket Pulse sent, so
        // FreshService has not seen it — write it onto the FS ticket as an incoming
        // note by the requester; the later FS conversation sync lands on this row.
        await this._writeReplyToFreshService(ticket, entry, email, { isAgentReply, agent, keepClosed });
      }
    } catch (err) {
      logger.warn(`FreshService side of the reply on ${ticketDisplayRef(ticket)} not queued (non-fatal): ${err.message}`);
    }
  }

  /** Closed or Resolved (the workspace's own status names, by base). Never throws. */
  async _isClosedOrResolved(ticket) {
    const base = await Promise.resolve()
      .then(() => statusService.resolveBaseStatus(ticket.workspaceId, ticket.status))
      .catch(() => null);
    if (base) return base === 'Closed' || base === 'Resolved';
    return /^(closed|resolved)$/i.test(String(ticket?.status || '').trim());
  }

  /**
   * FS-born write-back of an inbound reply (17 Sep 2026). Requester replies go
   * in as `incoming` notes attributed to the requester's FreshService user (so
   * FreshService shows "Olina replied", and its own requester-responded rules
   * fire); an agent's Outlook reply goes in as a public note with a marker.
   * Never throws — the reply is already on the ticket here; a failed write-back
   * leaves the row `failed` for the next reconcile and a warning in the log.
   */
  async _writeReplyToFreshService(ticket, entry, email, { isAgentReply = false, agent = null, keepClosed = false } = {}) {
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    // FreshService switch: never to an adopted ticket's old FS ticket, never while Off.
    if (ticket?.mirrorState === 'adopted') return null;
    if (!(await fsGate(ticket.workspaceId, 'reply_or_note'))) {
      await Promise.resolve()
        .then(() => prisma.ticketThreadEntry.update({ where: { id: entry.id }, data: { mirrorState: 'none' } }))
        .catch(() => {});
      return null;
    }
    try {
      const client = await mirrorService.getInteractiveClient(ticket.workspaceId);
      if (typeof client?.addNote !== 'function') throw new Error('FreshService is not configured for this workspace');
      const requesterFsId = ticket.requesterFreshserviceId === null || ticket.requesterFreshserviceId === undefined ? null : Number(ticket.requesterFreshserviceId);
      // A reply kept off a closed ticket (QA 11-09 #3) goes in as a marked public note,
      // not an incoming requester note, so FreshService's own "requester replied" rules leave it closed.
      const asRequester = !isAgentReply && !keepClosed && Number.isFinite(requesterFsId) && requesterFsId > 0;
      const who = agent ? `${agent.name || agent.email} <${agent.email}>` : `${email.fromName || email.from} <${email.from}>`;
      // The team mailbox's own Outlook reply (28 Nov 2026): a private note, so the
      // FreshService ticket never shows it as a reply it could e-mail again.
      const teamMailbox = isAgentReply && entry.rawPayload?.teamMailbox?.address ? entry.rawPayload.teamMailbox : null;
      const marker = asRequester
        ? ''
        : teamMailbox
          ? `<p style="font-size:12px;color:#64748b;margin:0 0 6px"><b>[Ticket Pulse]</b> Reply sent from ${esc(teamMailbox.address)} in Outlook</p>`
          : `<p style="font-size:12px;color:#64748b;margin:0 0 6px"><b>[Ticket Pulse]</b> ${esc(who)} · ${isAgentReply ? 'agent reply' : 'reply'} received by e-mail</p>`;
      // Answers typed inside the quote ride along as simple pairs, never the whole e-mail.
      const body = `${marker}${entry.bodyHtml || textToHtml(entry.bodyText || entry.content || '')}${inlineAnswersHtml(entry.rawPayload?.inlineAnswers)}`;
      let attachments = [];
      try {
        const { default: attachmentService } = await import('./attachmentService.js');
        attachments = await attachmentService.buffersForThreadEntry(entry.id);
      } catch { attachments = []; }
      // An assignee who works in FreshService only is told by FreshService that the requester answered.
      const notify = isAgentReply ? null : await fsOnlyAssigneeEmail(ticket);
      const result = await client.addNote(Number(ticket.freshserviceTicketId), body, {
        // A partner team's reply (DS hand-over) is stored private; so is its copy.
        isPrivate: entry.isPrivate === true || Boolean(teamMailbox),
        incoming: !isAgentReply && !keepClosed,
        attachments,
        ...(asRequester ? { userId: requesterFsId } : {}),
        ...(notify ? { notifyEmails: [notify] } : {}),
      });
      const fsId = result?.conversation?.id || result?.id || null;
      await Promise.resolve().then(() => prisma.ticketThreadEntry.update({
        where: { id: entry.id },
        data: { mirrorState: 'mirrored', mirroredAt: new Date(), ...(fsId ? { externalEntryId: fsConversationEntryId(fsId) } : {}) },
      })).catch(() => {});
      logger.info(`Inbound reply on ${ticketDisplayRef(ticket)} written back to FreshService (conversation ${fsId || 'n/a'}, ${asRequester ? 'as requester' : 'marked'})`);
      return fsId;
    } catch (err) {
      logger.warn(`FreshService write-back of inbound reply failed for ${ticketDisplayRef(ticket)} (non-fatal): ${err.message}`);
      await Promise.resolve().then(() => prisma.ticketThreadEntry.update({ where: { id: entry.id }, data: { mirrorState: 'failed' } })).catch(() => {});
      return null;
    }
  }

  /** rawPayload.forwarded — the FW-3 data contract (no migration). */
  _forwardedMeta(agent, email, parsed, { sliced }) {
    const emails = (list) => (Array.isArray(list) ? list : []).map((a) => a?.email).filter(Boolean);
    return {
      kind: 'forward',
      byEmail: agent.email,
      byName: agent.name,
      byTechnicianId: agent.id,
      receivedAt: email.receivedAt instanceof Date ? email.receivedAt.toISOString() : (email.receivedAt || null),
      originalFrom: parsed.original.email,
      originalFromName: parsed.original.name || null,
      originalDate: parsed.original.date instanceof Date ? parsed.original.date.toISOString() : null,
      originalDateRaw: parsed.original.dateRaw || null,
      originalSubject: parsed.original.subject || null,
      originalTo: emails(parsed.original.to),
      originalCc: emails(parsed.original.cc),
      client: parsed.client,
      sliced,
      parser: PARSER_VERSION,
    };
  }

  /**
   * Resolve the exclusions for the inbound Cc merge (MB-1d) and run it:
   * the mailbox itself (handled inside mergeInboundCc), the ticket's
   * requester (they are the To of every reply) and known agent addresses in
   * the workspace (agents read the thread in-app; cc'ing them would echo
   * every reply back into the mailbox). Returns null when nothing changes.
   */
  async _mergeReplyCc(connection, ticket, email) {
    const mailboxAddress = ownAddresses(connection);
    const probe = mergeInboundCc(ticket.ccEmails, email, { mailboxAddress });
    if (probe.added.length === 0 && probe.dropped.length === 0) return null;

    // A meeting invite's attendees never join the ticket's Cc (QA 11-09 #8): a plain
    // invite a person attached from the skipped list adds nobody; a forward, not its attendees.
    const meeting = email.meetingInvite || judgeMeetingMail(email);
    if (meeting && !meeting.forwarded) return null;
    const exclude = [...(meeting?.attendees || [])];
    let requesterEmail = ticket.requester?.email || null;
    if (!requesterEmail && ticket.requesterId) {
      const requester = await prisma.requester.findUnique({ where: { id: ticket.requesterId }, select: { email: true } });
      requesterEmail = requester?.email || null;
    }
    if (requesterEmail) exclude.push(requesterEmail);

    const candidates = [...probe.added, ...probe.dropped];
    const agents = await prisma.technician.findMany({
      where: { workspaceId: ticket.workspaceId, email: { in: candidates, mode: 'insensitive' } },
      select: { email: true },
    });
    for (const agent of agents) if (agent?.email) exclude.push(agent.email);

    const merged = mergeInboundCc(ticket.ccEmails, email, { mailboxAddress, exclude });
    return merged.added.length ? merged : null;
  }

  /**
   * New TP-born ticket from an unmatched message. `intake` (from
   * agentIntakeService.classifyIntake) picks the shape:
   *   forward  → requester = the quoted original sender (FW-3)
   *   agent_cc → requester = the external recipient, agent's words = first
   *              public agent reply (RL-3 rule 2)
   *   fresh / anything else → the sender is the requester (today's behaviour)
   */
  async createTicketFromEmail(connection, email, intake = null) {
    connection = await this._withAliases(connection);
    // The last line (24 Nov 2026 mail loop): every ticket made from a mail comes
    // through here, a person's or Mail triage's "Create ticket" on held mail too.
    // A ticket for one of our own mailboxes is refused; choosing who it is for works.
    const ownRequester = await this._ownMailboxRequester(connection, email, intake);
    if (ownRequester) {
      logger.warn(`Mailbox ingest: refused a ticket for ${ownRequester}, one of our own mailboxes ("${email?.subject}")`);
      throw new ValidationError(
        `This e-mail would become a ticket for ${ownRequester}, one of our own team mailboxes. Choose who the ticket is for.`,
        { code: 'own_mailbox_requester', requester: ownRequester },
      );
    }
    if (intake?.kind === 'forward') return this._createFromForward(connection, email, intake);
    if (intake?.kind === 'agent_cc') return this._createFromAgentCc(connection, email, intake);
    return this._createFresh(connection, email, intake);
  }

  _routingDefaults(connection) {
    return {
      // Mailbox→group routing: AP@ lands in the AP group, AR@ in AR, etc.
      ...(connection.defaultGroupId ? { groupId: connection.defaultGroupId.toString() } : {}),
      // Internal (TP-native) group routing — a mailbox can default into an internal group.
      ...(connection.defaultInternalGroupId ? { internalGroupId: connection.defaultInternalGroupId } : {}),
      ...(connection.defaultTicketType ? { ticketType: connection.defaultTicketType } : {}),
    };
  }

  /**
   * Recipients of a meeting invite, attendees removed (QA 11-09 #8). A plain
   * invite (filed by a person from the skipped list) keeps only the mailbox on
   * To and no Cc — its To/Cc are the attendees. A forwarded invite keeps what
   * the forwarder addressed, minus anyone on the quoted invite.
   */
  _withoutAttendees(recipients, email, connection) {
    if (!recipients) return recipients;
    const meeting = email?.meetingInvite || judgeMeetingMail(email);
    if (!meeting) return recipients;
    const to = recipients.to_emails || [];
    const cc = recipients.cc_emails || [];
    const next = meeting.forwarded
      ? (() => {
        const drop = new Set((meeting.attendees || []).map((a) => String(a).toLowerCase()));
        return { to_emails: to.filter((a) => !drop.has(a)), cc_emails: cc.filter((a) => !drop.has(a)) };
      })()
      : { to_emails: to.filter((a) => isOwnAddress(a, ownAddresses(connection))), cc_emails: [] };
    const removed = (to.length + cc.length) - (next.to_emails.length + next.cc_emails.length);
    if (removed > 0) logger.info(`Mailbox ingest: ${removed} meeting attendee(s) of "${email.subject}" left off the ticket's recipients`);
    return next;
  }

  /** At most MAX_CARRIED_CC addresses carried from a mail onto a new ticket's Cc; logged when cut. */
  _capCarriedCc(list, label = '') {
    const all = Array.isArray(list) ? list : [];
    if (all.length <= MAX_CARRIED_CC) return all;
    logger.warn(`Mailbox ingest: ${all.length} Cc addresses on ${label || 'a new ticket'} — kept the first ${MAX_CARRIED_CC}`);
    return all.slice(0, MAX_CARRIED_CC);
  }

  _subjectFor(raw) {
    const subject = String(raw || '').trim() || '(no subject)';
    return subject.length >= 3 ? subject.slice(0, 500) : `Email: ${subject}`;
  }

  /**
   * Today's behaviour: the sender is the requester. The hold queue's "Create
   * ticket (for <address>)" action reuses this path with
   * `{ kind:'fresh', forcedRequester, createdVia:'held_reply', heldMessageId, resolvedBy }`:
   * forcedRequester wins over email.from, createdVia defaults to 'email'.
   */
  async _createFresh(connection, email, intake = null) {
    const subject = String(email.subject || '').trim() || '(no subject)';
    const forcedRequester = String(intake?.forcedRequester || '').trim().toLowerCase() || null;
    const createdVia = intake?.createdVia || 'email';
    const helpdesk = isHelpdeskMailbox(connection);
    // A3: keep what the schema can store and attach the whole message, where it used to throw.
    const inline = helpdesk ? await this._inlineImages(connection, email, email.bodyHtml) : null;
    // A plain-text mail has no HTML part at all (Graph returns it as text): until 12 Oct 2026 its
    // ticket was created with an EMPTY description (TP-1870), so triage and Auto-help had nothing to read.
    const fullBody = (inline ? inline.html : email.bodyHtml)
      || (email.bodyText && String(email.bodyText).trim() ? textToHtml(String(email.bodyText)) : null);
    const oversized = Boolean(fullBody) && fullBody.length > DESCRIPTION_KEEP;
    const description = oversized
      ? `${fullBody.slice(0, fullBody.lastIndexOf('>', DESCRIPTION_KEEP) + 1 || DESCRIPTION_KEEP)}<p><em>This message was longer than a ticket description holds. The whole message is attached as original-message.html.</em></p>`
      : fullBody;
    const payload = {
      subject: this._subjectFor(subject),
      description,
      priority: 2,
      requesterEmail: forcedRequester || email.from,
      requesterName: forcedRequester ? null : (email.fromName || null),
      runAiTriage: true,
      ...this._routingDefaults(connection),
    };
    // Persist who the email was addressed to (QA 08-05 #3): graphMailClient
    // already fetched to/cc. A meeting invite (QA 11-09 #8) never carries its
    // attendees into the ticket. Worked out before the ticket exists (24 Nov
    // 2026): the "Ticket arrived" workflows run inside createTicket, so the
    // lists are handed to them in memory (mailRecipients). The row still gets
    // them below, after creation, exactly as before.
    const recipients = this._withoutAttendees(emailRecipients(email), email, connection);
    let ccEmails = [];
    if (recipients) {
      // A8 (helpdesk): the people copied, without the mailbox itself, the sender or the agents, ten at most.
      // A side mailbox keeps storing the Cc line as it arrived, up to MAX_CARRIED_CC.
      ccEmails = this._capCarriedCc(recipients.cc_emails, `"${subject}"`);
      if (helpdesk) {
        const agents = await prisma.technician.findMany({ where: { workspaceId: connection.workspaceId, isActive: true, email: { not: null } }, select: { email: true } })
          .then((rows) => rows.map((r) => String(r.email || '').toLowerCase())).catch(() => []);
        const onBehalf = email.onBehalfOf?.email ? [email.onBehalfOf.email] : [];
        ccEmails = mergeInboundCc([], { cc: [...(recipients.cc_emails || []), ...onBehalf] }, { mailboxAddress: ownAddresses(connection), exclude: [String(email.from || '').toLowerCase(), ...agents] }).next;
      }
    }
    // Did the mail come straight to this mailbox (its address or an alias on
    // To/Cc)? Not, for a list or an unknown alias (typically a released held
    // mail): then its To line is nobody we should copy.
    const mailboxOwn = ownAddresses(connection);
    const viaMailbox = Boolean(recipients)
      && [...(recipients.to_emails || []), ...(recipients.cc_emails || [])].some((a) => isOwnAddress(a, mailboxOwn));
    const intakeMailbox = intakeMailboxRecord(connection);
    const options = {
      sourceChannel: TICKET_SOURCE.EMAIL,
      createdVia,
      ...(recipients ? { mailRecipients: { toEmails: recipients.to_emails, ccEmails, viaMailbox } } : {}),
      // QA 11-24 item 11: the "Intake mailbox" workflow condition.
      ...(intakeMailbox ? { intakeMailbox } : {}),
    };
    let ticket;
    try {
      ticket = await ticketService.createTicket(connection.workspaceId, payload, SYSTEM_ACTOR, options);
    } catch (err) {
      // A2: an internal address Entra does not list as a person (a shared mailbox, a device, a
      // distribution list) is refused as a requester, which protects against typed guesses. On
      // the team's front door the mail itself proves the address sends mail: keep it, unverified.
      if (!helpdesk || !/is not a mailbox in this organisation/i.test(String(err?.message || ''))) throw err;
      const { default: requesterRepository } = await import('./requesterRepository.js');
      const address = String(payload.requesterEmail || '').trim().toLowerCase();
      const requester = await requesterRepository.findByEmail(address)
        || await requesterRepository.createNative({ email: address, name: email.fromName || address.split('@')[0], entraMissing: true });
      logger.info(`Mailbox ingest: ${address} is not a person in the directory; kept as an unverified requester for "${subject}"`);
      const rest = { ...payload };
      delete rest.requesterEmail;
      delete rest.requesterName;
      ticket = await ticketService.createTicket(connection.workspaceId, { ...rest, requesterId: requester.id }, SYSTEM_ACTOR, options);
    }
    if (oversized) {
      await import('./attachmentService.js').then(({ default: attachmentService }) => (attachmentService.isConfigured()
        ? attachmentService.upload({ workspaceId: connection.workspaceId, ticketId: ticket.id, threadEntryId: null, fileName: 'original-message.html', contentType: 'text/html', buffer: Buffer.from(fullBody, 'utf8'), uploadedBy: email.from, source: 'email' })
        : null)).catch((err) => logger.warn(`Full message not attached for ${ticket.displayRef} (non-fatal): ${err.message}`));
    }
    if (helpdesk && typeof mirrorService?.drainForTicket === 'function') {
      // Do not wait for the 60-second mirror worker (half of IT's copies took 54 s, one in ten
      // nearly five minutes): FreshService sends the 'Received' e-mail when the copy appears.
      Promise.resolve().then(() => mirrorService.drainForTicket(ticket.id, connection.workspaceId))
        .catch((err) => logger.warn(`Immediate copy to FreshService not started for ${ticket.displayRef} (the worker will do it): ${err.message}`));
    }
    if (intake?.relatedTicketId) {
      await import('./ticketLinkService.js').then(({ default: links }) => links.link(ticket.id, connection.workspaceId, { relatedTicketId: intake.relatedTicketId, kind: 'related_to' }, SYSTEM_ACTOR))
        .catch((err) => logger.warn(`Link to the mentioned ticket not added for ${ticket.displayRef} (non-fatal): ${err.message}`));
    }
    const heldReply = intake?.heldMessageId
      ? { heldMessageId: intake.heldMessageId, resolvedBy: intake.resolvedBy || null, ...(forcedRequester ? { forcedRequester } : {}) }
      : null;

    // The recipients worked out above, stored on the row (same columns FS sync
    // fills). Non-fatal on failure.
    if (recipients) {
      await prisma.ticket.update({
        where: { id: ticket.id },
        data: { toEmails: recipients.to_emails, ccEmails },
      }).catch((err) => {
        logger.warn(`Email recipients not persisted for ${ticket.displayRef} (non-fatal): ${err.message}`);
      });
    }

    // Remember the originating message id so follow-ups thread to this ticket.
    // QA 10-13 #3: this entry is the first thing in the conversation, and until now it held only
    // Graph's bodyPreview, which is plain text cut at 255 characters ("...our Vancouver office is").
    // It now carries the message as it arrived: the same HTML as the description, and its whole text.
    const openingText = String(ticket?.descriptionText || email.bodyText || '').trim().slice(0, ORIGINAL_TEXT_KEEP)
      || email.bodyPreview || null;
    const mailThread = mailThreadPayload(connection, email);
    // The size the writer drew each pasted picture at (13 Dec 2026), for the reply e-mails;
    // {} still marks the entry as recorded (see the reply path).
    const inlineSizes = inline ? (inline.sizes || {}) : null;
    if (email.internetMessageId) {
      await prisma.ticketThreadEntry.create({
        data: {
          ticketId: ticket.id,
          workspaceId: connection.workspaceId,
          externalEntryId: `graph-${email.id}`,
          source: 'email_inbound',
          eventType: 'original_email',
          actorName: email.fromName || email.from,
          actorEmail: email.from,
          authorType: 'requester',
          incoming: true,
          isPrivate: false,
          visibility: 'public',
          ...(description ? { bodyHtml: description } : {}),
          bodyText: openingText,
          content: openingText,
          occurredAt: email.receivedAt || new Date(),
          emailMessageId: email.internetMessageId,
          title: 'Original email',
          ...(recipients || heldReply || email.onBehalfOf || intakeMailbox || mailThread.mailThread || inlineSizes ? {
            rawPayload: {
              ...(recipients || {}),
              ...(heldReply ? { heldReply } : {}),
              ...(email.onBehalfOf ? { onBehalfOf: email.onBehalfOf } : {}),
              ...(intakeMailbox ? { intakeMailbox } : {}),
              ...mailThread,
              ...(inlineSizes ? { inlineSizes } : {}),
            },
          } : {}),
        },
      }).catch(() => {});
    }

    // An agent's forward we could not parse (no header block, or the quoted
    // sender is the agent/mailbox/invalid): today's behaviour + a system
    // note + `forwarded_intake_unparsed` so the requester swap is one click.
    if (intake?.agent && intake?.decision?.rule === 'agent_forward_unparsed') {
      await this._noteUnparsedForward(connection, ticket, email, intake);
    }

    const storedFiles = [];
    const attachmentNotice = await this._captureAttachments(connection, email, { id: ticket.id, workspaceId: connection.workspaceId }, null, inline?.fetched || null, storedFiles);
    if (attachmentNotice) {
      logger.warn(`Attachment capture notice for ${ticket.displayRef}: ${attachmentNotice.trim()}`);
    }
    // QA 10-13 #1: the files that came with the mail never reached the FreshService copy (they
    // belong to the ticket, not to a reply, and only reply files were copied). FreshService cannot
    // show a picture inside the description from our storage, so the copy gets them in one note.
    if (helpdesk && storedFiles.length > 0 && typeof mirrorService?.enqueueAttachments === 'function') {
      await mirrorService.enqueueAttachments(connection.workspaceId, ticket.id, storedFiles)
        .catch((err) => logger.warn(`Files not queued for the FreshService copy of ${ticket.displayRef} (non-fatal): ${err.message}`));
    }

    logger.info(`Inbound email created ${ticket.displayRef} (from ${email.from}: "${subject}"${intake?.decision?.rule ? `, rule ${intake.decision.rule}` : ''}${heldReply ? `, from held #${heldReply.heldMessageId} by ${heldReply.resolvedBy || '?'}${forcedRequester ? ` for ${forcedRequester}` : ''}` : ''})`);
    return ticket;
  }

  /**
   * A private note on the ticket for files the e-mail carried that we could not
   * save (2 Dec 2026). The "[N attachment(s) could not be imported]" line only
   * reached the plain-text copy, which the ticket page never shows.
   */
  async _noteAttachmentsNotSaved(connection, email, ticket, skipped) {
    if (!ticket?.id || !Array.isArray(skipped) || !skipped.length) return;
    const why = (r) => ({
      too_large: 'over 25 MB',
      not_a_file: 'a cloud link, not a file',
      item_unreadable: "an attached e-mail that couldn't be read",
      capture_failed: 'Outlook could not hand them over just then',
    }[r] || "couldn't be stored");
    const list = skipped.map((f) => `${f.name || 'attachment'} (${why(f.reason)})`).join('; ');
    const text = `Ticket Pulse couldn't save ${skipped.length === 1 ? 'a file' : `${skipped.length} files`} from ${email.from || 'this e-mail'}: ${list}. The original e-mail is still in ${connection.address}; open it in Outlook to get ${skipped.length === 1 ? 'it' : 'them'}.`;
    await prisma.ticketThreadEntry.create({
      data: {
        ticketId: ticket.id,
        workspaceId: connection.workspaceId,
        source: 'email_inbound',
        eventType: 'note',
        actorName: SYSTEM_ACTOR.name,
        actorEmail: SYSTEM_ACTOR.email,
        authorType: 'system',
        incoming: false,
        isPrivate: true,
        visibility: 'private',
        bodyText: text,
        content: text,
        occurredAt: new Date(),
        title: 'Attachments not saved',
        rawPayload: { attachmentsNotSaved: { messageId: email.internetMessageId || null, mailbox: connection.address, files: skipped.map((f) => ({ name: f.name || null, reason: f.reason || null })) } },
      },
    }).catch((err) => logger.warn(`Attachments-not-saved note failed for ticket ${ticket.id} (non-fatal): ${err.message}`));
  }

  async _noteUnparsedForward(connection, ticket, email, intake) {
    const now = new Date();
    const reason = intake.decision?.details?.reason || 'no_header_block';
    const text = `Forwarded by ${intake.agent.name} (${intake.agent.email}) — Ticket Pulse could not identify the original sender (${reason.replace(/_/g, ' ')}), so the agent is the requester. Change the requester if this was forwarded on someone's behalf.`;
    const note = await prisma.ticketThreadEntry.create({
      data: {
        ticketId: ticket.id,
        workspaceId: connection.workspaceId,
        source: 'email_inbound',
        eventType: 'note',
        actorName: SYSTEM_ACTOR.name,
        actorEmail: SYSTEM_ACTOR.email,
        authorType: 'system',
        incoming: false,
        isPrivate: true,
        visibility: 'private',
        bodyText: text,
        content: text,
        occurredAt: now,
        title: 'Forwarded email — sender not identified',
        rawPayload: { agentIntake: { kind: 'forward_unparsed', technicianId: intake.agent.id, reason, client: intake.decision?.details?.client || null } },
      },
    }).catch(() => null);
    await ticketActivityRepository.create({
      ticketId: ticket.id,
      activityType: 'forwarded_intake_unparsed',
      performedBy: SYSTEM_ACTOR.name,
      performedAt: now,
      details: {
        source: 'email_inbound',
        actorEmail: SYSTEM_ACTOR.email,
        byEmail: intake.agent.email,
        byName: intake.agent.name,
        byTechnicianId: intake.agent.id,
        reason,
        parser: PARSER_VERSION,
        ...(note?.id ? { noteEntryId: note.id } : {}),
      },
    }).catch(() => {});
  }

  /**
   * FW-3: an agent forwarded a requester's mail — the requester is the quoted sender.
   * DS hand-over follow-ups: a partner team's forward (`intake.partner`) is filed
   * the same way, with the team as the forwarder ("Forwarded by <team>"): never
   * the requester, never on "Also for", and its covering note is the team's.
   */
  async _createFromForward(connection, email, intake) {
    const { parsed, partner = null } = intake;
    // Who forwarded it: the agent, or the partner team ({ email, name, id: null }).
    const agent = intake.agent || (partner ? { id: null, name: partner.label, email: partner.address } : null);
    const original = parsed.original;
    // The OUTER subject wins (QA 09-22 #2): what the agent typed on the
    // forward's subject line is the ticket's subject, FW:/Fwd: prefixes
    // stripped. The quoted "Subject:" header is only the fallback for a
    // client that blanks the outer line. (TP-1626 lost "(THIS IS A TEST)".)
    // A partner's structured hand-off (QA 11-30 #4) names the request's own
    // subject (`intake.subject`); its mail subject is the triage wrapper.
    const subject = this._subjectFor(intake.subject || agentIntake.stripSubject(email.subject) || original.subject);
    const sliced = Boolean(parsed.originalHtml || parsed.originalText);
    const description = parsed.originalHtml
      || (parsed.originalText ? textToHtml(parsed.originalText) : null)
      || email.bodyHtml
      // A text-only partner hand-off without an Original message block: the whole body.
      || (partner && email.bodyText ? textToHtml(email.bodyText) : null)
      || null;

    const ticket = await ticketService.createTicket(connection.workspaceId, {
      subject,
      description,
      priority: 2,
      requesterEmail: original.email,
      requesterName: original.name || null,
      runAiTriage: true,
      // ccEmails deliberately stays [] — agents are never Cc'd (d7).
      ...this._routingDefaults(connection),
    }, SYSTEM_ACTOR, { sourceChannel: TICKET_SOURCE.EMAIL, createdVia: 'forward', ...intakeMailboxOption(connection) });

    const recipients = this._withoutAttendees(emailRecipients(email), email, connection);
    // A partner team's own addresses never land on the ticket's recipients
    // (QA 11-30 #4): replies go to the requester only.
    const partnerSide = partner
      ? new Set([partner.address, email.from, email.onBehalfOf?.email].map((a) => String(a || '').trim().toLowerCase()).filter(Boolean))
      : null;
    const toEmails = (recipients?.to_emails || []).filter((a) => !partnerSide || !partnerSide.has(String(a || '').trim().toLowerCase()));
    if (toEmails.length) {
      await prisma.ticket.update({
        where: { id: ticket.id },
        data: { toEmails },
      }).catch((err) => {
        logger.warn(`Email recipients not persisted for ${ticket.displayRef} (non-fatal): ${err.message}`);
      });
    }

    const forwarded = this._forwardedMeta(agent, email, parsed, { sliced });
    if (partner) forwarded.partnerTeam = { teamForwardId: partner.id ?? null, teamLabel: partner.label };
    if (partner && intake.handoff) {
      forwarded.partnerHandoff = {
        reference: intake.handoff.reference || null,
        categoryDetected: intake.handoff.category || null,
        originalSubject: intake.handoff.originalSubject || null,
      };
    }
    if (email.meetingInvite) {
      // A forwarded invite (QA 11-09 #8): its attendee list is not the ticket's business.
      forwarded.meetingInvite = true;
      forwarded.attendeesLeftOff = forwarded.originalTo.length + forwarded.originalCc.length;
      forwarded.originalTo = [];
      forwarded.originalCc = [];
    }
    const originalRecipients = {
      ...(forwarded.originalTo.length ? { to_emails: forwarded.originalTo } : {}),
      ...(forwarded.originalCc.length ? { cc_emails: forwarded.originalCc } : {}),
    };
    const originalText = (parsed.originalText || '').slice(0, 4000) || email.bodyPreview || null;

    // The original email: actor = the requester, occurredAt = when they
    // wrote it; the forward's Message-ID stays here for dedupe / rung 1.
    const originalEntry = await prisma.ticketThreadEntry.create({
      data: {
        ticketId: ticket.id,
        workspaceId: connection.workspaceId,
        externalEntryId: `graph-${email.id}`,
        source: 'email_inbound',
        eventType: 'original_email',
        actorName: original.name || original.email,
        actorEmail: original.email,
        authorType: 'requester',
        incoming: true,
        isPrivate: false,
        visibility: 'public',
        bodyText: originalText,
        content: originalText,
        occurredAt: original.date || email.receivedAt || new Date(),
        ...(email.internetMessageId ? { emailMessageId: email.internetMessageId } : {}),
        title: 'Original email',
        rawPayload: { ...originalRecipients, forwarded, ...mailThreadPayload(connection, email) },
      },
    }).catch((err) => {
      logger.warn(`Original-email entry not written for ${ticket.displayRef} (non-fatal): ${err.message}`);
      return null;
    });

    // The agent's covering note (private, agent-authored) when they wrote one.
    let noteEntry = null;
    const noteText = String(parsed.noteText || '').trim();
    if (noteText) {
      noteEntry = await prisma.ticketThreadEntry.create({
        data: {
          ticketId: ticket.id,
          workspaceId: connection.workspaceId,
          source: 'email_inbound',
          eventType: 'note',
          actorName: agent.name,
          actorEmail: agent.email,
          // A partner team's note is the other team's words, kept for our team
          // only, in the same shape as its replies ("Reply from <team>").
          authorType: partner ? 'requester' : 'agent',
          incoming: Boolean(partner),
          isPrivate: true,
          visibility: 'private',
          bodyHtml: parsed.noteHtml || null,
          bodyText: noteText,
          content: noteText,
          occurredAt: email.receivedAt || new Date(),
          // FreshService switch: no copy in an Off workspace ('none', never a stuck 'pending').
          mirrorState: (await isFreshServiceOff(connection.workspaceId)) ? 'none' : 'pending',
          title: partner ? `${intake.handoff ? 'Hand-off note' : 'Forwarding note'} from ${partner.label}` : 'Forwarding note',
          rawPayload: {
            forwarded,
            ...(partner
              ? { partnerForward: { teamForwardId: partner.id ?? null, teamLabel: partner.label, from: partner.address } }
              : { agentIntake: { kind: 'forward_note', technicianId: agent.id } }),
          },
        },
      }).catch((err) => {
        logger.warn(`Forwarding-note entry not written for ${ticket.displayRef} (non-fatal): ${err.message}`);
        return null;
      });
      if (noteEntry) await Promise.resolve(mirrorService.enqueueThreadEntry(connection.workspaceId, ticket.id, noteEntry.id)).catch(() => {});
    }

    await ticketActivityRepository.create({
      ticketId: ticket.id,
      activityType: 'forwarded_intake',
      performedBy: SYSTEM_ACTOR.name,
      performedAt: new Date(),
      details: {
        source: 'email_inbound',
        actorEmail: SYSTEM_ACTOR.email,
        byEmail: agent.email,
        byName: agent.name,
        byTechnicianId: agent.id,
        ...(partner ? { partnerTeam: forwarded.partnerTeam } : {}),
        ...(forwarded.partnerHandoff ? { partnerHandoff: forwarded.partnerHandoff } : {}),
        originalFrom: forwarded.originalFrom,
        originalFromName: forwarded.originalFromName,
        originalDate: forwarded.originalDate,
        originalSubject: forwarded.originalSubject,
        client: forwarded.client,
        sliced,
        parser: PARSER_VERSION,
        emailMessageId: email.internetMessageId,
        ...(originalEntry?.id ? { entryId: originalEntry.id } : {}),
        ...(noteEntry?.id ? { noteEntryId: noteEntry.id } : {}),
      },
    }).catch(() => {});

    const attachmentNotice = await this._captureAttachments(connection, email, { id: ticket.id, workspaceId: connection.workspaceId }, originalEntry?.id || null);
    if (attachmentNotice) {
      logger.warn(`Attachment capture notice for ${ticket.displayRef}: ${attachmentNotice.trim()}`);
    }

    logger.info(`Inbound forward created ${ticket.displayRef} for ${original.email} (forwarded by ${partner ? `${partner.label}, ${agent.email}` : agent.email}, client ${parsed.client}, sliced ${sliced}: "${subject}")`);
    return ticket;
  }

  /**
   * RL-3 rule 2: an agent replied to (or wrote) a requester with the mailbox
   * in Cc. The requester is the external recipient, the quoted original (when
   * the parser found one) is the description, the agent's own words become
   * the first public agent reply — already delivered by Outlook, so it is
   * marked deliveryState:'external' and never re-sent. The agent is assigned
   * ("I'm on it"); the requester ack is suppressed.
   */
  async _createFromAgentCc(connection, email, intake) {
    const { agent, parsed, requester, quotedOriginal } = intake;
    const now = new Date();
    const subject = this._subjectFor(agentIntake.stripSubject(email.subject) || quotedOriginal?.subject || '');
    const description = quotedOriginal
      ? (quotedOriginal.html || (quotedOriginal.text ? textToHtml(quotedOriginal.text) : null))
      : (email.bodyHtml || (email.bodyText ? textToHtml(email.bodyText) : null));
    const agentHtml = parsed.hasHeaderBlock
      ? (parsed.noteHtml || (parsed.noteText ? textToHtml(parsed.noteText) : null))
      : email.bodyHtml;
    const agentText = parsed.hasHeaderBlock
      ? (parsed.noteText || null)
      : (email.bodyText || email.bodyPreview || null);
    const assign = agentIntake.agentCcIntakeEnabled(connection);
    const attendees = new Set(email.meetingInvite?.attendees || []);
    const otherExternals = (intake.externals || []).filter((e) => e !== requester.email && !attendees.has(e)).slice(0, MAX_CC_EMAILS);

    const ticket = await ticketService.createTicket(connection.workspaceId, {
      subject,
      description: description || null,
      priority: 2,
      requesterEmail: requester.email,
      requesterName: requester.name || null,
      // The agent is on it: assign at creation (existing assign path — episode
      // + 'assigned' audit by SYSTEM_ACTOR); AI still classifies, never reassigns.
      ...(assign ? { assignedTechId: agent.id, runAiTriage: false, aiClassifyOnly: true } : { runAiTriage: true }),
      // The agent already replied — no "we received your request" ack.
      notifyRequester: true, // team 'Ticket arrived' still fires…
      suppressRequesterAck: true, // …but the requester already got the agent's reply — no second ack
      ...(otherExternals.length ? { ccEmails: otherExternals } : {}),
      ...this._routingDefaults(connection),
    }, SYSTEM_ACTOR, { sourceChannel: TICKET_SOURCE.EMAIL, createdVia: 'agent_cc', ...intakeMailboxOption(connection) });

    const recipients = emailRecipients(email);
    if (recipients?.to_emails?.length) {
      await prisma.ticket.update({
        where: { id: ticket.id },
        data: { toEmails: recipients.to_emails },
      }).catch((err) => {
        logger.warn(`Email recipients not persisted for ${ticket.displayRef} (non-fatal): ${err.message}`);
      });
    }

    // The requester's original words (quoted by the agent) — no Message-ID
    // here: the mail's id belongs to the agent's reply below.
    let originalEntry = null;
    if (quotedOriginal) {
      const originalText = (quotedOriginal.text || '').slice(0, 4000) || null;
      originalEntry = await prisma.ticketThreadEntry.create({
        data: {
          ticketId: ticket.id,
          workspaceId: connection.workspaceId,
          source: 'email_inbound',
          eventType: 'original_email',
          actorName: requester.name || requester.email,
          actorEmail: requester.email,
          authorType: 'requester',
          incoming: true,
          isPrivate: false,
          visibility: 'public',
          bodyText: originalText,
          content: originalText,
          occurredAt: quotedOriginal.date || email.receivedAt || now,
          title: 'Original email (quoted by agent)',
          rawPayload: {
            agentIntake: { kind: 'agent_cc_original', technicianId: agent.id, quotedFrom: parsed.original.email, originalDateRaw: quotedOriginal.dateRaw || null, client: parsed.client, parser: PARSER_VERSION },
          },
        },
      }).catch((err) => {
        logger.warn(`Quoted-original entry not written for ${ticket.displayRef} (non-fatal): ${err.message}`);
        return null;
      });
    }

    // The agent's reply — FIRST PUBLIC AGENT REPLY, delivered by Outlook.
    const agentEntry = await prisma.ticketThreadEntry.create({
      data: {
        ticketId: ticket.id,
        workspaceId: connection.workspaceId,
        externalEntryId: `graph-${email.id}`,
        source: 'email_inbound',
        eventType: 'reply',
        actorName: agent.name,
        actorEmail: agent.email,
        authorType: 'agent',
        incoming: false,
        isPrivate: false,
        visibility: 'public',
        bodyHtml: agentHtml || null,
        bodyText: agentText,
        content: agentText,
        occurredAt: email.receivedAt || now,
        ...(email.internetMessageId ? { emailMessageId: email.internetMessageId } : {}),
        // FreshService switch: no copy in an Off workspace ('none', never a stuck 'pending').
        mirrorState: (await isFreshServiceOff(connection.workspaceId)) ? 'none' : 'pending',
        rawPayload: {
          ...(recipients || {}),
          ...mailThreadPayload(connection, email),
          deliveryState: 'external',
          agentIntake: { kind: 'agent_cc', technicianId: agent.id, requester: requester.email, hasQuotedOriginal: Boolean(quotedOriginal), client: parsed.client, parser: PARSER_VERSION },
        },
      },
    }).catch((err) => {
      logger.warn(`Agent-reply entry not written for ${ticket.displayRef} (non-fatal): ${err.message}`);
      return null;
    });
    if (agentEntry) await Promise.resolve(mirrorService.enqueueThreadEntry(connection.workspaceId, ticket.id, agentEntry.id)).catch(() => {});

    await ticketActivityRepository.create({
      ticketId: ticket.id,
      activityType: 'agent_cc_intake',
      performedBy: SYSTEM_ACTOR.name,
      performedAt: now,
      details: {
        source: 'email_inbound',
        actorEmail: SYSTEM_ACTOR.email,
        byEmail: agent.email,
        byName: agent.name,
        byTechnicianId: agent.id,
        requester: requester.email,
        viaQuotedFrom: Boolean(intake.decision?.details?.viaQuotedFrom),
        assigned: assign,
        requesterAckSuppressed: true,
        externals: intake.externals || [],
        client: parsed.client,
        parser: PARSER_VERSION,
        emailMessageId: email.internetMessageId,
        ...(agentEntry?.id ? { entryId: agentEntry.id } : {}),
        ...(originalEntry?.id ? { originalEntryId: originalEntry.id } : {}),
      },
    }).catch(() => {});

    const attachmentNotice = await this._captureAttachments(connection, email, { id: ticket.id, workspaceId: connection.workspaceId }, agentEntry?.id || null);
    if (attachmentNotice) {
      logger.warn(`Attachment capture notice for ${ticket.displayRef}: ${attachmentNotice.trim()}`);
    }

    logger.info(`Agent-Cc intake created ${ticket.displayRef} for ${requester.email} (agent ${agent.email}${assign ? ', assigned' : ''}, quoted original ${Boolean(quotedOriginal)}: "${subject}")`);
    return ticket;
  }
}

export default new MailboxIngestService();
