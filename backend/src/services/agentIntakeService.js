/**
 * Agent-initiated intake (Mega 09-01 Phase FW-2 + RL-3) — the ONE module the
 * mailbox ingest uses to recognise a workspace agent as the sender and decide
 * what an unmatched inbound mail is:
 *
 *   forward                → an agent forwarded a requester's mail to the
 *                            mailbox: requester = the quoted `From:`.
 *   agent_cc               → an agent replied to (or wrote) a requester with
 *                            the mailbox in Cc: requester = the external
 *                            recipient, the agent's words = first public reply.
 *   agent_no_requester     → an agent mail with reply evidence but nobody to
 *                            file it for (agents-only To, mailbox Bcc'd) → hold.
 *   ambiguous_sender       → the quoted From contradicts the recipients → hold.
 *   external_reply_unknown → a non-agent reply to mail we never sent → hold.
 *   fresh                  → a new conversation → create as today.
 *
 * The decision table (RL-3) is evaluated AFTER the matching ladder found no
 * ticket; `classifyIntake` never touches the ladder. Rung 4 (sender+recency)
 * is the ingest's job — this module only tells it which address to use
 * (`recencySender`) and it is NEVER the agent.
 */
import prisma from './prisma.js';
import { freshserviceTicketNumbers } from '../utils/freshserviceRefs.js';
import logger from '../utils/logger.js';
import { decodeEntities } from '../utils/htmlText.js';
import { parseForwardedMail, stripSubjectPrefixes } from '../utils/forwardedMailParser.js';
import { looksLikeLoopMail } from '../utils/loopMail.js';
import { looksLikeHelpdeskAck } from '../utils/helpdeskAck.js';
import { machineSenderMatch } from './machineSenderService.js';
import { parsePartnerHandoff } from '../utils/partnerHandoffParser.js';
import { isValidEmailAddress } from '../utils/emailAddress.js';

// Mirrors mailboxIngestService.LOOP_SENDERS (kept local to avoid a module cycle).
const LOOP_SENDERS = /(mailer-daemon|postmaster|no-?reply|donotreply|do-not-reply)@/i;
// QA 12-17 Q-B: the shared requester/recipient address check (the requester
// picked here goes on to ticketService's schema, which uses the same one).
const EMAIL_SHAPE = { test: (address) => isValidEmailAddress(address) };
export const REPLY_SUBJECT_RE = /^\s*(?:\[[^\]]{1,40}\]\s*)?(re|aw|sv|antw|fw|fwd|wg|tr)\s*:/i;
const BODY_HEAD_BYTES = 2048;

export const NEW_TICKET_POLICIES = ['create', 'replies_only', 'hold_unmatched'];
export const DEFAULT_NEW_TICKET_POLICY = 'hold_unmatched';

/** Effective per-mailbox policy — works before the RL-4 migration lands. */
export function newTicketPolicy(connection) {
  const v = String(connection?.newTicketPolicy ?? DEFAULT_NEW_TICKET_POLICY).toLowerCase();
  return NEW_TICKET_POLICIES.includes(v) ? v : DEFAULT_NEW_TICKET_POLICY;
}

/** Per-mailbox switch for rule 2 (agent Cc intake), default ON. */
export function agentCcIntakeEnabled(connection) {
  return connection?.agentCcIntake !== false;
}

export function normalizeEmail(s) {
  const v = String(s || '').trim().toLowerCase();
  const angle = v.match(/<([^<>]+)>/);
  return (angle ? angle[1] : v).trim();
}

function addressList(raw) {
  const parts = Array.isArray(raw) ? raw : String(raw || '').split(/[,;]/);
  return [...new Set(parts.map(normalizeEmail).filter((a) => a.includes('@')))];
}

/** Angle-bracketed ids from In-Reply-To/References (same shape as the ingest's helper). */
export function headerMessageIds(email) {
  const raw = `${email?.inReplyTo || ''} ${email?.references || ''}`;
  return [...new Set([...raw.matchAll(/<[^<>\s]+>/g)].map((m) => m[0]))];
}

/**
 * Every address that IS this mailbox: its own address first, then its
 * "also known as" addresses (11 Nov 2026). People write to a public address
 * (receivables@) that delivers into the connected mailbox (ar-tickets@); the
 * ingest attaches the list as `connection.aliases` (mailboxAliasService).
 */
export function mailboxAddresses(connection) {
  const list = [connection?.address, ...(Array.isArray(connection?.aliases) ? connection.aliases : [])];
  return [...new Set(list.map(normalizeEmail).filter((a) => a.includes('@')))];
}

/**
 * Is `address` the mailbox (or a `mailbox+tag@` variant of it)? `mailboxAddress`
 * is one address or a list (the mailbox and its also-known-as addresses).
 */
export function isMailboxAddress(address, mailboxAddress) {
  const a = normalizeEmail(address);
  if (!a) return false;
  const bases = (Array.isArray(mailboxAddress) ? mailboxAddress : [mailboxAddress]).map(normalizeEmail).filter(Boolean);
  const m = a.match(/^([^@+]+)\+[^@]*@(.+)$/);
  return bases.some((base) => {
    if (a === base) return true;
    const [baseLocal, baseDomain] = base.split('@');
    return Boolean(m) && m[1] === baseLocal && m[2] === baseDomain;
  });
}

/** Active workspace technician by email (case-insensitive), or null. */
export async function resolveAgentSender(workspaceId, fromEmail) {
  const email = normalizeEmail(fromEmail);
  if (!email || !EMAIL_SHAPE.test(email)) return null;
  try {
    const tech = await prisma.technician.findFirst({
      where: { workspaceId, isActive: true, email: { equals: email, mode: 'insensitive' } },
      select: { id: true, name: true, email: true },
    });
    return tech ? { id: tech.id, name: tech.name, email: normalizeEmail(tech.email) } : null;
  } catch (err) {
    logger.warn(`agentIntake: technician lookup failed for ${email} (treating as non-agent): ${err.message}`);
    return null;
  }
}

/** Active technicians among `addresses` (lowercased set). */
async function agentAddressesAmong(workspaceId, addresses) {
  const list = addresses.filter((a) => EMAIL_SHAPE.test(a));
  if (!list.length) return new Set();
  try {
    const rows = await prisma.technician.findMany({
      where: { workspaceId, isActive: true, email: { in: list, mode: 'insensitive' } },
      select: { email: true },
    });
    return new Set(rows.map((r) => normalizeEmail(r.email)).filter(Boolean));
  } catch (err) {
    logger.warn(`agentIntake: recipient technician lookup failed (non-fatal): ${err.message}`);
    return new Set();
  }
}

/**
 * Reply evidence (rung 0): threading headers, a reply/forward subject prefix,
 * or our own markers in the body head ([TP-n], "Ticket received: #", the TP
 * footer). Also scans the first ~2 KB of the body for TP-/#-refs so the ingest
 * can make one last matching attempt before falling through.
 */
export function looksLikeReply(email) {
  const evidence = [];
  if (headerMessageIds(email).length) evidence.push('threading_headers');
  const prefix = String(email?.subject || '').match(REPLY_SUBJECT_RE);
  if (prefix) evidence.push('subject_prefix');
  const subjectPrefixKind = prefix ? (/^(fw|fwd|wg|tr)$/i.test(prefix[1]) ? 'forward' : 'reply') : null;

  const head = bodyHead(email);
  if (/\[TP-\d+\]/i.test(head)) evidence.push('body_tp_token');
  if (/ticket received:\s*#/i.test(head)) evidence.push('body_ack_subject');
  if (/sent (?:by|from) ticket pulse|ticket pulse mail/i.test(head)) evidence.push('body_tp_footer');

  const tp = [...new Set([...head.matchAll(/\bTP-(\d{3,})\b/gi)].map((m) => Number(m[1])))];
  // 12 Oct 2026: also the bracketed shapes FreshService mail carries ([INC-n], [#SR-n], [#n]).
  const fs = [...new Set([
    // Not after '&': "&#128522;" is an emoji left encoded, not ticket #128522 (10 Nov 2026).
    ...[...head.matchAll(/(?<![\w&-])#(\d{5,})\b/g)].map((m) => Number(m[1])),
    ...freshserviceTicketNumbers(head),
  ])];
  // A forward prefix ALONE is weak evidence: a requester forwarding a vendor
  // mail is a legitimate new ticket. Callers hold on `strongEvidence`;
  // agent rules still see the prefix (a forward of a thread is their case).
  const strongEvidence = evidence.filter((e) => e !== 'subject_prefix' || subjectPrefixKind !== 'forward');
  return { isReply: evidence.length > 0, evidence, strongEvidence, subjectPrefixKind, bodyRefs: { tp, fs } };
}

function bodyHead(email) {
  const raw = email?.bodyText && String(email.bodyText).trim()
    ? String(email.bodyText)
    : stripTags(email?.bodyHtml || email?.bodyPreview || '');
  return raw.slice(0, BODY_HEAD_BYTES);
}

function stripTags(html) {
  const text = String(html || '')
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    // An out-of-range code point is dropped to a space, never left as digits.
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (m, code) => {
      const n = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code);
      return Number.isFinite(n) && n <= 0x10ffff ? m : ' ';
    });
  // Every entity decoded once by the shared decoder (Dec 2026): Outlook's "&#128522;"
  // emoji, &quot; and the rest; "&amp;#123;" stays the literal text "&#123;".
  return decodeEntities(text);
}

/**
 * Who the mail was addressed to, classified against the mailbox and the
 * workspace's agents. `externals` = To ∪ Cc minus the mailbox (any +tag
 * variant), minus every active agent, minus loop senders, minus the sender.
 */
export async function recipientRoles(connection, email, { agentEmails = null } = {}) {
  const to = addressList(email?.to);
  const cc = addressList(email?.cc);
  // The mailbox and its also-known-as addresses: none of them is ever an
  // external recipient or a requester candidate.
  const mailbox = mailboxAddresses(connection);
  const mailboxInTo = to.some((a) => isMailboxAddress(a, mailbox));
  const mailboxInCc = cc.some((a) => isMailboxAddress(a, mailbox));
  const sender = normalizeEmail(email?.from);
  const all = [...new Set([...to, ...cc])];
  const agents = agentEmails ? new Set([...agentEmails].map(normalizeEmail)) : await agentAddressesAmong(connection.workspaceId, all);
  const externals = all.filter((a) => a !== sender
    && !isMailboxAddress(a, mailbox)
    && !agents.has(a)
    && !LOOP_SENDERS.test(a)
    && EMAIL_SHAPE.test(a));
  const agentRecipients = all.filter((a) => agents.has(a));
  return {
    to, cc, mailboxInTo, mailboxInCc,
    mailboxPresent: mailboxInTo || mailboxInCc,
    mailboxSoleTo: mailboxInTo && to.length === 1 && !cc.length,
    externals, agentRecipients,
  };
}

/**
 * Do we know ANY of these Message-IDs? Thread entries, notification
 * deliveries (provider_message_id and — when the RL-5 column exists —
 * message_id) and the hold queue (when the hold service exports
 * isKnownMessageId). Returns {known, via}.
 */
export async function isKnownReference(workspaceId, ids) {
  const refs = [...new Set((ids || []).filter(Boolean))];
  if (!refs.length) return { known: false, via: null };
  const bare = refs.map((r) => r.replace(/^<|>$/g, ''));
  const both = [...new Set([...refs, ...bare])];

  // RL-4: the hold service's lookup is a superset (thread entries ∪
  // notification_deliveries message_id/provider_message_id ∪ held rows) —
  // one call when it is deployed; the layered queries below are the
  // fallback for a build without it.
  try {
    const { default: holdService } = await import('./mailboxHoldService.js');
    if (typeof holdService?.isKnownMessageId === 'function') {
      const known = await holdService.isKnownMessageId(workspaceId, both);
      return { known: Boolean(known), via: known ? 'hold_service' : null };
    }
  } catch { /* hold service not present — layered fallback */ }

  const entry = await prisma.ticketThreadEntry.findFirst({
    where: { workspaceId, emailMessageId: { in: both } }, select: { id: true },
  }).catch(() => null);
  if (entry) return { known: true, via: 'thread_entry' };

  const delivery = await prisma.notificationDelivery.findFirst({
    where: { workspaceId, providerMessageId: { in: both } }, select: { id: true },
  }).catch(() => null);
  if (delivery) return { known: true, via: 'notification_delivery' };

  // RL-5: the RFC Message-ID column; absent until that migration lands.
  try {
    const byMessageId = await prisma.notificationDelivery.findFirst({
      where: { workspaceId, messageId: { in: both } }, select: { id: true },
    });
    if (byMessageId) return { known: true, via: 'notification_delivery_message_id' };
  } catch { /* column not there yet */ }

  return { known: false, via: null };
}

/**
 * Pre-ladder context for an agent sender: parse the body once, decide which
 * address rung 4 may use (never the agent) and the subject the ref rungs see.
 */
export async function prepareAgentContext(connection, email, agent) {
  const subject = String(email?.subject || '');
  const parsed = parseForwardedMail({ html: email?.bodyHtml, text: email?.bodyText, subject });
  const roles = await recipientRoles(connection, email);
  const mailbox = mailboxAddresses(connection);
  const original = parsed.original;
  const originalOk = Boolean(original.email)
    && EMAIL_SHAPE.test(original.email)
    && original.email !== agent.email
    && !isMailboxAddress(original.email, mailbox)
    && !LOOP_SENDERS.test(original.email);

  let recencySender = null;
  if (parsed.isForward && originalOk) recencySender = original.email;
  else if (roles.externals.length) recencySender = pickRequester(roles.externals, parsed, originalOk).email;

  return {
    agent,
    parsed,
    roles,
    originalOk,
    subjectForMatch: stripSubjectPrefixes(subject),
    recencySender,
  };
}

function pickRequester(externals, parsed, originalOk) {
  const quoted = originalOk && parsed.hasHeaderBlock ? parsed.original.email : null;
  if (quoted && externals.includes(quoted)) return { email: quoted, name: parsed.original.name || null };
  return { email: externals[0], name: null };
}

/**
 * DS hand-over follow-ups (Nov 2026): a partner team (an enabled hand-over row
 * in Team forwards) forwarding someone's request to the mailbox as NEW mail is
 * filed like an agent's forward: the quoted original sender is the requester,
 * and the team is recorded as the forwarder. `partner` = { id, label, email }.
 * Null (today's behaviour: the team is the requester) unless ALL of:
 *   - an explicit forward signal: a forward subject prefix (FW:/Fwd:…) or a
 *     Gmail / Apple Mail forward marker. A header block alone is not one: the
 *     partner's help desk quotes our hand-over forward in its own notices
 *     ("[SOL-4411] Power app form fails"), and that must never become a ticket;
 *   - not automatic: the loop check (minus self-send) and the help-desk
 *     acknowledgement heuristic (on what the team wrote above the quote);
 *   - a usable quoted sender: an address, not the team's own, not one of our
 *     mailboxes (`ownAddresses`, every workspace's), not a machine sender
 *     (the defaults or the workspace's list), inside the workspace's internal
 *     domains when it has them (a spoofed partner From cannot file for
 *     outsiders);
 *   - the quoted sender is not the requester of a ticket handed over to this
 *     team (that mail is the team's side of our own hand-over).
 * Lookups that fail mean null (today's behaviour). Never throws.
 * QA 11-30 #4: the partner's structured hand-off format is tried first
 * (partnerHandoffIntake) and, when it matches, returns the same shape.
 */
export async function partnerForwardIntake(connection, email, partner, { ownAddresses = [], reply = null } = {}) {
  if (!partner) return null;
  try {
    // QA 11-30 #4: the partner's structured "[Handoff]" mail first (it has no
    // forward prefix or header block, so the forward parse never sees it).
    const handoff = await partnerHandoffIntake(connection, email, partner, { ownAddresses, reply });
    if (handoff) return handoff;

    const parsed = parseForwardedMail({ html: email?.bodyHtml, text: email?.bodyText, subject: String(email?.subject || '') });
    if (!parsed.isForward) return null;
    const explicitForward = parsed.subjectPrefix?.kind === 'forward' || parsed.marker === 'gmail' || parsed.marker === 'apple';
    if (!explicitForward) return null;
    if (looksLikeLoopMail(email || {}, null)) return null;
    if (looksLikeHelpdeskAck({ subject: email?.subject, text: parsed.noteText || '' })) return null;

    const original = parsed.original || {};
    const originalEmail = normalizeEmail(original.email);
    const from = normalizeEmail(email?.from);
    if (!(await partnerRequesterOk(connection, email, partner, originalEmail, ownAddresses))) return null;
    const workspaceId = connection?.workspaceId;
    if (partner.label) {
      const handedOver = await prisma.ticket.findFirst({
        where: {
          workspaceId,
          handedOverTo: partner.label,
          requester: { is: { email: { equals: originalEmail, mode: 'insensitive' } } },
        },
        select: { id: true },
      });
      if (handedOver) return null;
    }
    return buildPartnerForward({ partner, from, parsed, original, originalEmail, reply: reply || looksLikeReply(email) });
  } catch (err) {
    logger.warn(`agentIntake: partner forward check failed for mail from ${email?.from} (filed as today): ${err.message}`);
    return null;
  }
}

function buildPartnerForward({ partner, from, parsed, original, originalEmail, reply }) {
  return {
    kind: 'forward',
    agent: null,
    partner: { id: partner.id ?? null, label: partner.label || from, address: from },
    parsed,
    original: { ...original, email: originalEmail },
    reply,
    decision: {
      rule: 'partner_forward',
      details: {
        from, partnerTeam: partner.label || null, teamForwardId: partner.id ?? null, originalFrom: originalEmail,
        client: parsed.client, sliced: Boolean(parsed.originalHtml || parsed.originalText),
      },
    },
  };
}

/**
 * The requester checks every partner-filed ticket shares (forward or
 * structured hand-off): a real address, not the partner's own side (From,
 * on-behalf-of, the team row), not one of our mailboxes, not a delivery or
 * no-reply address, not a machine sender, and inside the workspace's
 * internal domains when it has them. Lookups that fail throw (the callers
 * treat that as "not a partner forward").
 */
async function partnerRequesterOk(connection, email, partner, address, ownAddresses = [], { failClosed = false } = {}) {
  const candidate = normalizeEmail(address);
  const from = normalizeEmail(email?.from);
  const partnerSide = new Set([from, normalizeEmail(email?.onBehalfOf?.email), normalizeEmail(partner?.email)].filter(Boolean));
  const ours = [...mailboxAddresses(connection), ...(Array.isArray(ownAddresses) ? ownAddresses : [])];
  const ok = Boolean(candidate)
    && EMAIL_SHAPE.test(candidate)
    && !partnerSide.has(candidate)
    && !isMailboxAddress(candidate, ours)
    && !LOOP_SENDERS.test(candidate);
  if (!ok) return false;
  const workspaceId = connection?.workspaceId;
  if (await machineSenderMatch(workspaceId, candidate)) return false;
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { internalDomains: true } });
  const domains = (Array.isArray(workspace?.internalDomains) ? workspace.internalDomains : [])
    .map((d) => String(d || '').trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
  const domain = candidate.split('@')[1] || '';
  if (domains.length) return domains.some((d) => domain === d || domain.endsWith(`.${d}`));
  // No internal domains configured. `failClosed` (the structured hand-off):
  // only someone on the partner's own domain, never an outsider by default.
  if (failClosed) {
    const partnerDomains = new Set([from, normalizeEmail(partner?.email)].map((a) => a.split('@')[1] || '').filter(Boolean));
    return partnerDomains.has(domain);
  }
  return true;
}

/**
 * QA 11-30 #4 — a partner team's structured hand-off ("[Handoff] … request
 * from <name> - <subject> [#REF]", a Requester / Category detected /
 * Reference / Original subject table, then an "Original message" block; see
 * utils/partnerHandoffParser.js). Filed like a partner forward: the person in
 * the Requester row is the requester, the team the forwarder, the Original
 * subject the subject, the Original message the description; Reference and
 * Category detected ride in the decision details and the forwarding note.
 *
 * Only from a partner team (the caller passes `partner`), never for an
 * automatic REPLY (out-of-office, bounce; a triage system's auto-generated
 * mail is the format itself), never when the partner's words above the rows
 * read as their help desk's own receipt, and only with an acceptable
 * requester (partnerRequesterOk, failing CLOSED: with no internal domains
 * configured only an address on the partner's own domain is accepted).
 * Unlike the forward rule, a requester of a ticket we
 * handed over to this team is NOT refused here: that rule guards against the
 * partner's notices about OUR hand-over, which never use this format.
 */
export async function partnerHandoffIntake(connection, email, partner, { ownAddresses = [], reply = null } = {}) {
  if (!partner) return null;
  const handoff = parsePartnerHandoff({ html: email?.bodyHtml, text: email?.bodyText, subject: String(email?.subject || '') });
  if (!handoff) return null;
  if (looksLikeLoopMail(email || {}, null, { helpdesk: true })) return null;
  // The partner's own words above the rows are not their help desk's receipt.
  if (looksLikeHelpdeskAck({ subject: email?.subject, text: handoff.introText || '' })) return null;
  if (!(await partnerRequesterOk(connection, email, partner, handoff.requester.email, ownAddresses, { failClosed: true }))) return null;

  const from = normalizeEmail(email?.from);
  const facts = [
    handoff.reference ? `Reference: ${handoff.reference}` : null,
    handoff.category ? `Category detected: ${handoff.category}` : null,
    handoff.originalSubject ? `Original subject: ${handoff.originalSubject}` : null,
  ].filter(Boolean);
  const noteText = [`Handed to us by ${partner.label || from} (structured hand-off).`, ...facts].join('\n');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const noteHtml = `<p>${esc(`Handed to us by ${partner.label || from} (structured hand-off).`)}</p>${
    facts.length ? `<p>${facts.map(esc).join('<br>')}</p>` : ''}`;
  const original = {
    email: handoff.requester.email,
    name: handoff.requester.name || null,
    subject: handoff.originalSubject || null,
    date: null,
    dateRaw: null,
    to: [],
    cc: [],
  };
  // The forward parser's shape, so the existing forward filing path is reused as is.
  const parsed = {
    isForward: true,
    client: 'partner_handoff',
    marker: 'partner_handoff',
    subjectPrefix: null,
    hasHeaderBlock: false,
    original,
    originalHtml: handoff.originalHtml,
    originalText: handoff.originalText,
    noteText,
    noteHtml,
  };
  const intake = buildPartnerForward({ partner, from, parsed, original, originalEmail: handoff.requester.email, reply: reply || looksLikeReply(email) });
  intake.subject = handoff.subject || null;
  intake.handoff = { reference: handoff.reference, category: handoff.category, originalSubject: handoff.originalSubject };
  intake.decision.details = {
    ...intake.decision.details,
    format: 'partner_handoff',
    reference: handoff.reference,
    categoryDetected: handoff.category,
    originalSubject: handoff.originalSubject,
    originalBlock: handoff.hasOriginalBlock,
  };
  return intake;
}

/**
 * The RL-3 decision table, evaluated after the ladder found nothing.
 * Returns {kind, decision:{rule, details}, …kind-specific fields}.
 * `partner` (DS hand-over follow-ups): the partner team that sent this mail,
 * with `ownAddresses`, for partnerForwardIntake.
 */
export async function classifyIntake(connection, email, {
  knownReferenceFound = false, agent = undefined, ctx = null, partner = null, ownAddresses = [],
} = {}) {
  const from = normalizeEmail(email?.from);
  const resolvedAgent = agent === undefined ? await resolveAgentSender(connection.workspaceId, from) : agent;
  const reply = looksLikeReply(email);
  const refs = headerMessageIds(email);
  const policy = newTicketPolicy(connection);

  // Any known reference that the ladder could not thread (a reply to a HELD
  // message, or a delivery without a ticket) → never a new ticket.
  const refCheck = knownReferenceFound ? { known: true, via: 'ladder' } : await isKnownReference(connection.workspaceId, refs);
  if (refCheck.known) {
    return {
      kind: 'external_reply_unknown',
      agent: resolvedAgent,
      reply,
      decision: { rule: 'reply_to_known_unthreaded', details: { via: refCheck.via, refs, from, policy } },
    };
  }

  if (!resolvedAgent) {
    // A partner team's forward: filed for the original sender, like an agent's.
    // A "replies only" mailbox makes no ticket from new mail by anyone outside
    // the team, so it keeps today's hold there.
    const partnerForward = partner && policy !== 'replies_only'
      ? await partnerForwardIntake(connection, email, partner, { ownAddresses, reply })
      : null;
    if (partnerForward) return partnerForward;
    if (reply.strongEvidence.length) {
      return {
        kind: 'external_reply_unknown',
        agent: null,
        reply,
        decision: { rule: 'external_reply_unknown', details: { evidence: reply.evidence, refs, from, policy } },
      };
    }
    if (policy === 'replies_only') {
      return { kind: 'external_reply_unknown', agent: null, reply, decision: { rule: 'policy_replies_only', details: { from, policy } } };
    }
    return { kind: 'fresh', agent: null, reply, decision: { rule: 'fresh', details: { from, policy } } };
  }

  const context = ctx || await prepareAgentContext(connection, email, resolvedAgent);
  const { parsed, roles, originalOk } = context;
  const base = { agentId: resolvedAgent.id, agentEmail: resolvedAgent.email, from, refs, evidence: reply.evidence, policy, client: parsed.client };

  // Rule FW: a forwarded mail with a usable quoted From → original requester.
  if (parsed.isForward && originalOk) {
    return {
      kind: 'forward',
      agent: resolvedAgent,
      parsed,
      original: parsed.original,
      reply,
      decision: { rule: 'agent_forward', details: { ...base, originalFrom: parsed.original.email, sliced: Boolean(parsed.originalHtml || parsed.originalText) } },
    };
  }

  // Rule 2: agent-initiated intake — mailbox in Cc (or To with company),
  // at least one external recipient, every reference unknown (checked above).
  const mailboxShared = roles.mailboxInCc || (roles.mailboxInTo && !roles.mailboxSoleTo);
  if (roles.externals.length && mailboxShared) {
    if (!agentCcIntakeEnabled(connection)) {
      if (reply.isReply) {
        return {
          kind: 'agent_no_requester',
          agent: resolvedAgent,
          candidates: roles.externals.map((e) => ({ email: e })),
          reply,
          decision: { rule: 'agent_cc_intake_disabled', details: { ...base, externals: roles.externals } },
        };
      }
      return { kind: 'fresh', agent: resolvedAgent, reply, decision: { rule: 'agent_cc_intake_disabled_fresh', details: base } };
    }
    const quoted = originalOk && parsed.hasHeaderBlock ? parsed.original.email : null;
    if (quoted && !roles.externals.includes(quoted) && roles.externals.length > 1) {
      return {
        kind: 'ambiguous_sender',
        agent: resolvedAgent,
        candidates: [{ email: quoted, name: parsed.original.name || null }, ...roles.externals.map((e) => ({ email: e }))],
        reply,
        decision: { rule: 'agent_ambiguous_sender', details: { ...base, quotedFrom: quoted, externals: roles.externals } },
      };
    }
    const requester = pickRequester(roles.externals, parsed, originalOk);
    const quotedOriginal = parsed.hasHeaderBlock && (parsed.originalHtml || parsed.originalText)
      ? { html: parsed.originalHtml, text: parsed.originalText, date: parsed.original.date, dateRaw: parsed.original.dateRaw, subject: parsed.original.subject }
      : null;
    return {
      kind: 'agent_cc',
      agent: resolvedAgent,
      parsed,
      requester,
      quotedOriginal,
      externals: roles.externals,
      reply,
      decision: {
        rule: 'agent_cc_intake',
        details: { ...base, requester: requester.email, viaQuotedFrom: requester.email === quoted, externals: roles.externals, mailboxInCc: roles.mailboxInCc },
      },
    };
  }

  // Rule 4: an agent mail we cannot file for anyone — Bcc'd mailbox (absent
  // from the headers) with externals, or agents-only recipients with reply
  // evidence, or an unparseable forward.
  if (roles.externals.length && !roles.mailboxPresent) {
    return {
      kind: 'agent_no_requester',
      agent: resolvedAgent,
      candidates: roles.externals.map((e) => ({ email: e })),
      reply,
      decision: { rule: 'agent_bcc_mailbox', details: { ...base, externals: roles.externals } },
    };
  }
  // A forward we could not attribute (no header block, or the quoted sender
  // is the agent / the mailbox / not an address): today's behaviour — the
  // agent becomes the requester — plus a system note (FW-3 fallback).
  const forwardShaped = parsed.subjectPrefix.kind === 'forward' || parsed.isForward;
  if (forwardShaped && !originalOk && !refs.length) {
    const reason = !parsed.hasHeaderBlock ? 'no_header_block'
      : !parsed.original.email ? 'original_has_no_address'
        : parsed.original.email === resolvedAgent.email ? 'original_is_agent'
          : isMailboxAddress(parsed.original.email, mailboxAddresses(connection)) ? 'original_is_mailbox'
            : 'original_invalid';
    return {
      kind: 'fresh',
      agent: resolvedAgent,
      parsed,
      reply,
      decision: { rule: 'agent_forward_unparsed', details: { ...base, reason, hasHeaderBlock: parsed.hasHeaderBlock } },
    };
  }

  if (reply.isReply) {
    const candidates = [];
    if (originalOk && parsed.hasHeaderBlock) candidates.push({ email: parsed.original.email, name: parsed.original.name || null });
    for (const e of roles.externals) if (!candidates.some((c) => c.email === e)) candidates.push({ email: e });
    return {
      kind: 'agent_no_requester',
      agent: resolvedAgent,
      candidates,
      reply,
      decision: {
        rule: 'agent_reply_no_requester',
        details: { ...base, agentRecipients: roles.agentRecipients, hasHeaderBlock: parsed.hasHeaderBlock },
      },
    };
  }

  // Rule 5: an agent simply emailed the mailbox → they are the requester.
  return { kind: 'fresh', agent: resolvedAgent, reply, decision: { rule: 'fresh_from_agent', details: base } };
}

export { stripSubjectPrefixes as stripSubject };

export default {
  resolveAgentSender, looksLikeReply, classifyIntake, partnerForwardIntake, partnerHandoffIntake, prepareAgentContext, recipientRoles,
  isKnownReference, newTicketPolicy, agentCcIntakeEnabled, headerMessageIds, isMailboxAddress, mailboxAddresses, normalizeEmail,
  stripSubject: stripSubjectPrefixes,
};
