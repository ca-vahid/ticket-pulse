import crypto from 'node:crypto';
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { ValidationError, NotFoundError } from '../utils/errors.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import { decodeEntities } from '../utils/htmlText.js';
import { sanitizeNoteHtml } from './ticketApprovalService.js';
import { resolvePersonName } from './personDirectoryService.js';
import { renderApprovalMessageEmail, normalizeNoteHtmlForEmail } from './approvalEmailTemplate.js';
import { pickIngestMailbox } from './mailboxPicker.js';
import { stripQuotedHtml, stripQuotedText } from '../utils/replyQuoteStripper.js';

import { resolvePublicBaseUrl } from '../utils/publicBaseUrl.js';
import { readConditions, waitingOn } from './approvalConditions.js';

const escapeNoteHtml = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The ticket note for an approval question / comment / answer as rich text
 * (Vahid, 7 Oct 2026: a question with a table and bold text arrived in the
 * e-mail formatted but read as one flat paragraph on the ticket). The header
 * line stays plain; the message's own sanitized HTML is quoted under it, the
 * way the e-mail shows it. Null when the message had no HTML.
 */
export function approvalNoteHtml(header, messageHtml) {
  if (!messageHtml) return null;
  return `<p>${escapeNoteHtml(header)}</p><blockquote>${messageHtml}</blockquote>`;
}
/**
 * Approvals v3 — the conversation on a request (16 Sep 2026, Vahid).
 *
 * Every question, comment, answer, decision and hand-off is an
 * approval_messages row with an AUDIENCE:
 *   - 'requester'  everyone on the request may see it (requester, agent, approvers)
 *   - 'internal'   approvers + the agent only — the requester's e-mails and
 *                  pages never include it
 *
 * Recipients of a question/comment get an e-mail with a personal reply token:
 * the same token is the magic link (/approval-reply/<token>) AND the plus-
 * address key (<ingest>+ap<plusKey>@…) a mailbox reply comes back on.
 */

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const OPEN_STATUSES = ['pending', 'info_requested'];
const REPLY_TOKEN_DAYS = 45;
export const AUDIENCES = ['requester', 'internal'];
export const MESSAGE_KINDS = ['question', 'answer', 'comment', 'decision', 'handoff'];

const lc = (v) => String(v || '').trim().toLowerCase();
const looksLikeEmail = (s) => EMAIL_RE.test(String(s || '').trim());
const newToken = () => crypto.randomBytes(32).toString('base64url');
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const plusKeyFor = (token) => hashToken(token).slice(0, 12); // 12 hex chars — fits `+ap<key>` and is unguessable enough with the token hash behind it
export const PLUS_KEY_RE = /^([^@\s<>+]+)\+ap([a-f0-9]{8,24})@([^@\s<>]+)$/i;

function publicBaseUrl() {
  return resolvePublicBaseUrl({ warn: (m) => logger.warn(m) });
}

function textFromHtml(html) {
  // Entities decoded once, after the tags go (shared decoder, Dec 2026).
  return decodeEntities(String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(?:p|div|li|h[1-6])>/gi, '\n').replace(/<[^>]+>/g, ''))
    .replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/** Bare lower-case addresses from To/Cc values (arrays or comma strings, "Name <a@b>" allowed). */
export function addressesOf(...values) {
  const out = new Set();
  for (const v of values.flat(Infinity).flatMap((x) => String(x || '').split(/[,;]/))) {
    const m = String(v || '').match(/[^\s<>"',;]+@[^\s<>"',;]+/);
    if (m) out.add(m[0].toLowerCase());
  }
  return [...out];
}

/** Key of the plus-address on the recipient side of an inbound mail, or null. */
export function plusAddressApprovalKey(email, mailboxAddress = null) {
  const base = lc(mailboxAddress);
  const raw = [email?.to, email?.cc, email?.deliveredTo, email?.xOriginalTo].flatMap((v) => (Array.isArray(v) ? v : String(v || '').split(',')));
  for (const part of raw) {
    const s = String(part || '').trim();
    if (!s) continue;
    const angle = s.match(/<([^<>]+)>/);
    const address = (angle ? angle[1] : s).trim().toLowerCase();
    const m = address.match(PLUS_KEY_RE);
    if (!m) continue;
    if (base && `${m[1]}@${m[3]}` !== base) continue;
    return m[2].toLowerCase();
  }
  return null;
}

export const UNATTENDED_ASK = 'The requester is an unattended mailbox (an alert or integration sender) and is never e-mailed. Ask the approvers or the agent instead';
// Never address an unattended requester (QA 11-11 audit, after the workflow-engine gap).
export const mailable = (p) => Boolean(p && p.unattended !== true);

class ApprovalConversationService {
  // ------------------------------------------------------------ participants
  /**
   * Everyone on a request: the ticket requester, the agent who asked, and every
   * approver row in the group (any tier, any status). Names resolved.
   */
  async participants(approval) {
    const [ticket, rows] = await Promise.all([
      prisma.ticket.findUnique({ where: { id: approval.ticketId }, select: { id: true, subject: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, requester: { select: { name: true, email: true, unattended: true } } } }),
      approval.requestGroupId
        ? prisma.ticketApproval.findMany({ where: { requestGroupId: approval.requestGroupId, workspaceId: approval.workspaceId }, orderBy: { id: 'asc' }, select: { id: true, approverEmail: true, approverName: true, tier: true, status: true } })
        : Promise.resolve([{ id: approval.id, approverEmail: approval.approverEmail, approverName: approval.approverName, tier: approval.tier || 1, status: approval.status }]),
    ]);
    const nameOf = async (email, fallback = null) => fallback || (await resolvePersonName(email)) || String(email || '').split('@')[0];
    const requesterEmail = lc(ticket?.requester?.email);
    const agentEmail = lc(approval.requestedBy);
    // An unattended requester (an alert or integration mailbox) stays on the
    // request for display, flagged, and is never e-mailed (see mailable()).
    const requester = looksLikeEmail(requesterEmail)
      ? { role: 'requester', email: requesterEmail, name: ticket?.requester?.name || await nameOf(requesterEmail), ...(ticket?.requester?.unattended === true ? { unattended: true } : {}) }
      : null;
    const agent = looksLikeEmail(agentEmail) ? { role: 'agent', email: agentEmail, name: await nameOf(agentEmail) } : null;
    const seen = new Set();
    const approvers = [];
    for (const r of rows) {
      const email = lc(r.approverEmail);
      if (!looksLikeEmail(email) || seen.has(email)) continue;
      seen.add(email);
      approvers.push({ role: 'approver', email, name: await nameOf(email, r.approverName), tier: r.tier || 1, status: r.status, approvalId: r.id });
    }
    return { ticket, requester, agent, approvers };
  }

  roleOf(parts, email) {
    const e = lc(email);
    if (parts.requester && parts.requester.email === e) return 'requester';
    if (parts.agent && parts.agent.email === e) return 'agent';
    if (parts.approvers.some((a) => a.email === e)) return 'approver';
    return null;
  }

  /** Default To/Cc for a mode. `self` (the author) is never a recipient. */
  defaultRecipients(parts, mode, selfEmail) {
    const self = lc(selfEmail);
    const others = (list) => list.filter((p) => p && p.email !== self);
    const chainAndAgent = others([parts.agent, ...parts.approvers]).filter((p, i, arr) => arr.findIndex((x) => x.email === p.email) === i);
    if (mode === 'requester') {
      return { audience: 'requester', to: parts.requester ? [parts.requester] : [], cc: chainAndAgent };
    }
    return { audience: 'internal', to: chainAndAgent, cc: [] };
  }

  // ------------------------------------------------------------ messages
  async listForGroup(requestGroupId, { audience = null } = {}) {
    if (!requestGroupId) return [];
    const where = { requestGroupId };
    if (audience === 'requester') where.audience = 'requester';
    const rows = await prisma.approvalMessage.findMany({ where, orderBy: { id: 'asc' } });
    return rows.map((m) => this._shape(m));
  }

  async listForTicket(ticketId, workspaceId, { audience = null } = {}) {
    const where = { ticketId, workspaceId };
    if (audience === 'requester') where.audience = 'requester';
    const rows = await prisma.approvalMessage.findMany({ where, orderBy: { id: 'asc' } });
    return rows.map((m) => this._shape(m));
  }

  _shape(m) {
    return {
      id: m.id, kind: m.kind, audience: m.audience, requestGroupId: m.requestGroupId, approvalId: m.approvalId,
      author: { email: m.authorEmail, name: m.authorName || null, role: m.authorRole },
      bodyText: m.bodyText || null, bodyHtml: m.bodyHtml || null, via: m.via,
      to: m.toEmails || [], cc: m.ccEmails || [], inReplyToId: m.inReplyToId || null, createdAt: m.createdAt,
    };
  }

  /** Is there an unanswered INTERNAL question on this group? (→ "Waiting on approver" for the requester/agent view.) */
  async awaitingApprover(requestGroupId) {
    if (!requestGroupId) return false;
    const rows = await prisma.approvalMessage.findMany({ where: { requestGroupId, kind: { in: ['question', 'answer'] } }, orderBy: { id: 'asc' }, select: { id: true, kind: true, audience: true, inReplyToId: true } }).catch(() => []);
    const answered = new Set(rows.filter((r) => r.kind === 'answer' && r.inReplyToId).map((r) => r.inReplyToId));
    return rows.some((r) => r.kind === 'question' && r.audience === 'internal' && !answered.has(r.id));
  }

  /**
   * An approver (or admin acting for one) asks a question or leaves a comment.
   * `mode` picks the default audience; `to`/`cc` (e-mail arrays) narrow it —
   * they must be participants, and the requester can never be on an
   * 'internal' message.
   */
  async postMessage(approval, { kind = 'question', mode = 'requester', to = null, cc = null, bodyText = null, bodyHtml = null, via = 'app', author }) {
    if (!['question', 'comment'].includes(kind)) throw new ValidationError('kind must be "question" or "comment"');
    if (!OPEN_STATUSES.includes(approval.status)) throw new ValidationError(`This approval was already ${approval.status}`);
    const cleanHtml = bodyHtml ? sanitizeNoteHtml(bodyHtml) : null;
    const cleanText = String(bodyText || textFromHtml(cleanHtml) || '').trim();
    if (!cleanText) throw new ValidationError(kind === 'question' ? 'Type your question first' : 'Type your message first');

    const parts = await this.participants(approval);
    if (mode === 'requester' && parts.requester?.unattended) throw new ValidationError(UNATTENDED_ASK);
    const authorEmail = lc(author?.email || approval.approverEmail);
    const authorName = author?.name || approval.approverName || (await resolvePersonName(authorEmail)) || authorEmail.split('@')[0];
    const authorRole = this.roleOf(parts, authorEmail) || (lc(approval.approverEmail) === authorEmail ? 'approver' : 'agent');
    const defaults = this.defaultRecipients(parts, mode, authorEmail);
    const known = new Map([parts.requester, parts.agent, ...parts.approvers].filter(Boolean).map((p) => [p.email, p]));
    const pick = (list, fallback) => {
      if (!Array.isArray(list)) return fallback;
      return list.map(lc).filter((e) => known.has(e) && e !== authorEmail).map((e) => known.get(e));
    };
    let toList = pick(to, defaults.to);
    let ccList = pick(cc, defaults.cc).filter((p) => !toList.some((t) => t.email === p.email));
    const audience = defaults.audience;
    if (audience === 'internal') {
      const req = parts.requester?.email;
      toList = toList.filter((p) => p.email !== req);
      ccList = ccList.filter((p) => p.email !== req);
    }
    if (toList.length === 0 && ccList.length === 0) throw new ValidationError('Pick at least one person to send this to');
    if (audience === 'requester' && !toList.some((p) => p.role === 'requester')) {
      throw new ValidationError('"Ask the requester" needs the requester in To — use "Ask the approvers / agent only" otherwise');
    }

    const message = await prisma.approvalMessage.create({
      data: {
        workspaceId: approval.workspaceId, ticketId: approval.ticketId, approvalId: approval.id,
        requestGroupId: approval.requestGroupId || `single-${approval.id}`,
        kind, audience, authorEmail, authorName, authorRole,
        bodyText: cleanText, bodyHtml: cleanHtml, via,
        toEmails: toList.map((p) => p.email), ccEmails: ccList.map((p) => p.email),
      },
    });

    // A question to the requester parks the request (existing semantics);
    // an internal question leaves it with the approver.
    // While conditions wait on IT the row is already parked; a question to the
    // requester (the technician looping them in) leaves it as it is.
    const conditionsOpen = waitingOn(readConditions(approval.conditions), approval.status) === 'it';
    if (kind === 'question' && audience === 'requester' && !conditionsOpen) {
      const priorLog = Array.isArray(approval.clarificationLog) ? approval.clarificationLog : [];
      await prisma.ticketApproval.update({
        where: { id: approval.id },
        data: {
          status: 'info_requested', decisionNote: cleanText, approverName: approval.approverName || authorName,
          clarificationLog: [...priorLog, { question: cleanText, askedBy: authorEmail, askedAt: new Date().toISOString(), messageId: message.id }],
        },
      }).catch((err) => logger.warn(`Approval question: status update failed (non-fatal): ${err.message}`));
    }

    const questionHeader = `${kind === 'question' ? 'Question' : 'Comment'} ${audience === 'internal' ? '(approvers + agent only) ' : ''}from ${authorName} → ${[...toList, ...ccList].map((p) => p.name || p.email).join(', ')}:`;
    await this._ticketNote(approval, {
      actorName: authorName, actorEmail: authorEmail,
      body: `${questionHeader} "${cleanText}"`,
      html: approvalNoteHtml(questionHeader, cleanHtml),
      event: kind, messageId: message.id,
    });

    if (audience === 'requester') {
      // ONE e-mail in the ticket-reply format (Vahid, 27 Oct 2026). The author
      // is on its Cc too, so a Reply all reaches them like any conversation.
      const withAuthor = looksLikeEmail(authorEmail) && ![...toList, ...ccList].some((p) => p.email === authorEmail)
        ? [...ccList, { role: authorRole, email: authorEmail, name: authorName }]
        : ccList;
      await this._emailAsReply(approval, parts, message, { toList, ccList: withAuthor, from: { email: authorEmail, name: authorName, role: authorRole } });
    } else {
      await this._emailRecipients(approval, parts, message, { toList, ccList, authorName, authorRole });
    }
    await this._auditMessage(approval, message, { authorName, toList, ccList });
    // QA 12-01: a question also reaches the people asked on Teams (their own
    // choices hold). Not awaited — posting never waits on Teams.
    if (kind === 'question') this._notifyQuestionOnTeams(approval, parts, message, { toList, authorName });
    this._broadcast(approval);
    logger.info(`Approval ${kind} (${audience}) on ticket ${approval.ticketId} by ${authorName} → ${[...toList, ...ccList].map((p) => p.email).join(', ')}`);
    return this._shape(message);
  }

  /** QA 12-01 #3: one approval_message activity row per question / answer / comment. Never throws. */
  async _auditMessage(approval, message, { authorName, toList = [], ccList = [] }) {
    try {
      // No message text on the row (review): the words are on the ticket note.
      const { recordApprovalActivity, person } = await import('./approvalActivityLog.js');
      await recordApprovalActivity({
        ticketId: approval.ticketId,
        type: 'approval_message',
        performedBy: authorName || message.authorEmail,
        performedAt: message.createdAt || new Date(),
        details: {
          approvalId: approval.id, requestGroupId: message.requestGroupId, messageId: message.id,
          kind: message.kind, audience: message.audience, via: message.via,
          author: { ...person(message.authorEmail, authorName), role: message.authorRole },
          toPeople: toList.map((p) => person(p.email, p.name)), ccPeople: ccList.map((p) => person(p.email, p.name)),
          ...(message.inReplyToId ? { inReplyToId: message.inReplyToId } : {}),
        },
      });
    } catch (err) {
      logger.warn(`Approval message activity row failed (non-fatal): ${err.message}`);
    }
  }

  /** Fire-and-forget Teams card for a new question; never throws. */
  _notifyQuestionOnTeams(approval, parts, message, { toList, authorName }) {
    Promise.resolve().then(async () => {
      const recipients = (toList || []).filter((p) => p.role !== 'requester').map((p) => ({ email: p.email, name: p.name }));
      if (!recipients.length || !parts?.ticket) return;
      const [{ default: teams }, { excerpt }] = await Promise.all([import('./teamsNotificationService.js'), import('./approvalActivityLog.js')]);
      const category = approval.approvalCategoryId
        ? await prisma.approvalCategory.findUnique({ where: { id: approval.approvalCategoryId }, select: { name: true } }).catch(() => null)
        : null;
      await teams.notifyApprovalQuestion({
        workspaceId: approval.workspaceId, ticket: parts.ticket, messageId: message.id, recipients,
        askedByName: authorName, askedByEmail: message.authorEmail, excerpt: excerpt(message.bodyText), categoryName: category?.name || null,
      });
    }).catch((err) => logger.warn(`Approval question Teams notice skipped (non-fatal): ${err.message}`));
  }

  /**
   * An internal question the requester should answer (Vahid, 27 Oct 2026):
   * it goes to the requester as the asker's own question — same words, same
   * author — in the ticket-reply e-mail format, with everyone it was addressed
   * to (and whoever sent it on) on Cc. Their answer then reaches the asker,
   * with a link to decide, and the rest, like any question to the requester.
   * The internal question is closed with a line saying where it went.
   */
  async askRequesterInstead(messageId, actor) {
    const q = await prisma.approvalMessage.findUnique({ where: { id: Number(messageId) } });
    if (!q || q.kind !== 'question') throw new NotFoundError('Question not found');
    if (q.audience !== 'internal') throw new ValidationError('This question already went to the requester');
    const done = await prisma.approvalMessage.findFirst({ where: { inReplyToId: q.id, kind: 'answer' }, select: { id: true } });
    if (done) throw new ValidationError('This question was already answered');
    // The row that waits: the question's own while open, else the group's open one.
    let approval = q.approvalId ? await prisma.ticketApproval.findUnique({ where: { id: q.approvalId } }) : null;
    if (!approval || !OPEN_STATUSES.includes(approval.status)) {
      approval = await prisma.ticketApproval.findFirst({ where: { requestGroupId: q.requestGroupId, workspaceId: q.workspaceId, status: { in: OPEN_STATUSES } }, orderBy: { id: 'desc' } });
    }
    if (!approval) throw new ValidationError('This request is already decided');
    const parts = await this.participants(approval);
    if (!parts.requester) throw new ValidationError('This ticket has no requester to ask');
    if (parts.requester.unattended) throw new ValidationError(UNATTENDED_ASK);
    const actorEmail = lc(actor?.email);
    const allowed = actor?.role === 'admin' || actor?.workspaceRole === 'admin'
      || [lc(q.authorEmail), ...(q.toEmails || []).map(lc), ...(q.ccEmails || []).map(lc)].includes(actorEmail)
      || Boolean(this.roleOf(parts, actorEmail));
    if (!actorEmail || !allowed) throw new ValidationError('Only someone on this request (or an admin) can send it to the requester');

    const cc = [...new Set([...(q.toEmails || []), ...(q.ccEmails || []), actorEmail].map(lc).filter(Boolean))];
    const shaped = await this.postMessage(approval, {
      kind: 'question', mode: 'requester', to: [parts.requester.email], cc,
      bodyText: q.bodyText, bodyHtml: q.bodyHtml, via: 'app',
      author: { email: q.authorEmail, name: q.authorName },
    });
    const actorName = actor?.name || [parts.agent, ...parts.approvers].find((p) => p && p.email === actorEmail)?.name || actorEmail;
    await prisma.approvalMessage.create({
      data: {
        workspaceId: q.workspaceId, ticketId: q.ticketId, approvalId: q.approvalId, requestGroupId: q.requestGroupId,
        inReplyToId: q.id, kind: 'answer', audience: 'internal',
        authorEmail: actorEmail, authorName: actorName, authorRole: this.roleOf(parts, actorEmail) || 'agent',
        bodyText: `Sent to ${parts.requester.name || parts.requester.email} to answer. Their reply comes back here.`, via: 'app',
        toEmails: [lc(q.authorEmail)].filter(Boolean), ccEmails: [],
      },
    });
    logger.info(`Approval question ${q.id} on ticket ${q.ticketId} sent on to the requester by ${actorEmail}`);
    return shaped;
  }

  /**
   * An answer to a question/comment — from the magic link (token) or from a
   * mailbox reply (plusKey), or in-app (participant answering directly).
   */
  async answer({ token = null, plusKey = null, inReplyToId = null, approvalId = null, senderEmail = null, senderName = null, bodyText = null, bodyHtml = null, via = 'link', emailMessageId = null, seenBy = [] }) {
    let target = null; // the message being answered
    let tokenRow = null;
    if (token || plusKey) {
      tokenRow = await prisma.approvalReplyToken.findUnique({ where: token ? { tokenHash: hashToken(token) } : { plusKey: lc(plusKey) } });
      if (!tokenRow) throw new NotFoundError('This reply link is not valid');
      if (tokenRow.expiresAt && new Date(tokenRow.expiresAt) < new Date()) throw new ValidationError('This reply link has expired — ask the approver to send the question again');
      target = await prisma.approvalMessage.findUnique({ where: { id: tokenRow.messageId } });
    } else if (inReplyToId) {
      target = await prisma.approvalMessage.findUnique({ where: { id: Number(inReplyToId) } });
    }
    if (!target) throw new NotFoundError('The message you are answering no longer exists');

    // One e-mail is one answer (27 Oct 2026): a later mailbox poll read the same
    // reply again and saved it twice (approvals 161 and 176).
    if (emailMessageId) {
      const seen = await prisma.approvalMessage.findFirst({ where: { emailMessageId, requestGroupId: target.requestGroupId } });
      if (seen) {
        logger.info(`Approval answer ${seen.id} already holds ${emailMessageId} — the repeat is skipped`);
        return { message: this._shape(seen), approvalId: seen.approvalId, requestGroupId: target.requestGroupId, duplicate: true };
      }
    }

    const approval = approvalId
      ? await prisma.ticketApproval.findFirst({ where: { id: Number(approvalId), requestGroupId: target.requestGroupId } })
      : (await prisma.ticketApproval.findFirst({ where: { requestGroupId: target.requestGroupId, status: { in: OPEN_STATUSES } }, orderBy: { id: 'desc' } }))
        || (await prisma.ticketApproval.findFirst({ where: { requestGroupId: target.requestGroupId }, orderBy: { id: 'desc' } }));
    if (!approval) throw new NotFoundError('The approval behind this message no longer exists');

    const parts = await this.participants(approval);
    // Who is answering: the token's recipient by default; a mailbox reply may
    // come from any participant (a colleague replying from the Cc line).
    let email = lc(tokenRow?.recipientEmail);
    if (senderEmail && looksLikeEmail(senderEmail)) {
      const s = lc(senderEmail);
      if (this.roleOf(parts, s)) email = s;
      // One e-mail now goes to everyone on the request, so its reply address is
      // shared: a mail from someone outside the request is not theirs to answer.
      else if (!email || (via === 'email' && s !== email)) throw new ValidationError(`${s} is not part of this approval`);
    }
    if (!email) throw new ValidationError('Could not tell who is answering');
    const role = this.roleOf(parts, email) || (tokenRow ? 'requester' : 'agent');
    const name = senderName || [parts.requester, parts.agent, ...parts.approvers].find((p) => p && p.email === email)?.name || (await resolvePersonName(email)) || email.split('@')[0];

    const cleanHtml = bodyHtml ? sanitizeNoteHtml(stripQuotedHtml(bodyHtml)) : null;
    // The HTML body is the whole message; a plain-text body can be Graph's
    // 255-character preview, which cut answers off mid-word (27 Oct 2026).
    const cleanText = String((cleanHtml && textFromHtml(cleanHtml)) || stripQuotedText(bodyText || '') || '').trim();
    if (!cleanText) throw new ValidationError('Type your answer first');

    // The answer inherits the question's audience; a requester's answer is
    // always requester-visible (they wrote it).
    const audience = role === 'requester' ? 'requester' : target.audience;
    const asker = [parts.requester, parts.agent, ...parts.approvers].find((p) => p && p.email === lc(target.authorEmail));
    const message = await prisma.approvalMessage.create({
      data: {
        workspaceId: approval.workspaceId, ticketId: approval.ticketId, approvalId: approval.id,
        requestGroupId: target.requestGroupId, kind: 'answer', audience,
        authorEmail: email, authorName: name, authorRole: role,
        bodyText: cleanText, bodyHtml: cleanHtml, via, emailMessageId: emailMessageId || null,
        toEmails: asker ? [asker.email] : [lc(target.authorEmail)], ccEmails: [],
        inReplyToId: target.id,
      },
    });
    if (tokenRow) {
      await prisma.approvalReplyToken.update({ where: { id: tokenRow.id }, data: { usedAt: new Date(), useCount: { increment: 1 } } }).catch(() => {});
    }

    // A requester-audience question that was parked → back to pending, with the
    // answer on the legacy clarification log too.
    if (target.kind === 'question' && target.audience === 'requester') {
      const openRows = await prisma.ticketApproval.findMany({ where: { requestGroupId: target.requestGroupId, status: 'info_requested' } });
      for (const row of openRows) {
        // Conditions still wait on IT's answers: the requester's answer helps
        // the technician; it does not hand the request back to the approver.
        if (waitingOn(readConditions(row.conditions), row.status) === 'it') continue;
        const log = Array.isArray(row.clarificationLog) ? [...row.clarificationLog] : [];
        const idx = log.findIndex((c) => c && c.messageId === target.id && !c.answer);
        const stamped = { answer: cleanText, answeredBy: email, answeredAt: new Date().toISOString() };
        if (idx >= 0) log[idx] = { ...log[idx], ...stamped };
        else log.push({ question: target.bodyText, askedBy: target.authorEmail, askedAt: target.createdAt?.toISOString?.() || null, messageId: target.id, ...stamped });
        await prisma.ticketApproval.update({ where: { id: row.id }, data: { status: 'pending', decisionNote: null, clarificationLog: log } }).catch(() => {});
      }
    }

    const answerHeader = `Answer ${audience === 'internal' ? '(approvers + agent only) ' : ''}from ${name}${via === 'email' ? ' by e-mail' : ''}:`;
    await this._ticketNote(approval, {
      actorName: name, actorEmail: email,
      body: `${answerHeader} "${cleanText}"`,
      html: approvalNoteHtml(answerHeader, cleanHtml),
      event: 'answer', messageId: message.id,
    });

    if (target.audience === 'requester') {
      // Everyone on a Reply all already has the answer; the rest get it as a
      // reply in the same conversation. No separate "Answer on" e-mail.
      await this._relayAnswer(approval, parts, target, message, { email, name, role, seenBy });
    } else {
      await this._notifyApproversOfAnswer(approval, parts, target, message, { name });
    }
    await this._auditMessage(approval, message, { authorName: name, toList: asker ? [asker] : [] });
    this._broadcast(approval);
    logger.info(`Approval answer (${audience}, ${via}) on ticket ${approval.ticketId} by ${name}`);
    return { message: this._shape(message), approvalId: approval.id, requestGroupId: target.requestGroupId };
  }

  /** What a reply-link holder may see: the question, and the thread at their audience level. */
  async viewForReplyToken(token) {
    const tokenRow = await prisma.approvalReplyToken.findUnique({ where: { tokenHash: hashToken(token) } });
    if (!tokenRow) throw new NotFoundError('This reply link is not valid');
    const target = await prisma.approvalMessage.findUnique({ where: { id: tokenRow.messageId } });
    if (!target) throw new NotFoundError('The message behind this link no longer exists');
    const approval = (await prisma.ticketApproval.findFirst({ where: { requestGroupId: target.requestGroupId, status: { in: OPEN_STATUSES } }, orderBy: { id: 'desc' } }))
      || (await prisma.ticketApproval.findFirst({ where: { requestGroupId: target.requestGroupId }, orderBy: { id: 'desc' } }));
    if (!approval) throw new NotFoundError('The approval behind this link no longer exists');
    const parts = await this.participants(approval);
    const recipient = lc(tokenRow.recipientEmail);
    const role = this.roleOf(parts, recipient) || 'requester';
    const audience = role === 'requester' ? 'requester' : null;
    const thread = await this.listForGroup(target.requestGroupId, { audience });
    const category = approval.approvalCategoryId ? await prisma.approvalCategory.findUnique({ where: { id: approval.approvalCategoryId }, select: { name: true } }).catch(() => null) : null;
    return {
      recipient: { email: recipient, name: [parts.requester, parts.agent, ...parts.approvers].find((p) => p && p.email === recipient)?.name || null, role },
      question: this._shape(target),
      thread,
      approval: { id: approval.id, status: approval.status, category: category?.name || null, requestGroupId: target.requestGroupId, expired: Boolean(tokenRow.expiresAt && new Date(tokenRow.expiresAt) < new Date()) },
      ticket: { id: parts.ticket?.id, displayRef: parts.ticket ? ticketDisplayRef(parts.ticket) : null, subject: parts.ticket?.subject || null },
      participants: { requester: parts.requester, agent: parts.agent, approvers: parts.approvers },
    };
  }

  // ------------------------------------------------------------ signature
  /** The approver's signature for the decision e-mail: their saved one, else a generated Entra card. */
  async signatureFor(workspaceId, email) {
    const e = lc(email);
    if (!looksLikeEmail(e)) return null;
    try {
      const { getEnabledSignatureForSend } = await import('./userSignatureService.js');
      const saved = await getEnabledSignatureForSend(workspaceId, e);
      if (saved?.html) return { html: saved.html, source: 'saved' };
    } catch { /* fall through */ }
    let name = null; let title = null; let dept = null; let phone = null;
    try {
      const { default: azureAdService } = await import('./azureAdService.js');
      if (typeof azureAdService?.isConfigured === 'function' && azureAdService.isConfigured() && typeof azureAdService.resolveAddress === 'function') {
        const res = await azureAdService.resolveAddress(e);
        if (res?.status === 'found' || res?.status === 'alias') {
          name = res.displayName || null; title = res.jobTitle || null; dept = res.department || null; phone = res.businessPhone || res.mobilePhone || null;
        }
      }
    } catch { /* Entra unavailable */ }
    if (!name) name = (await resolvePersonName(e)) || e.split('@')[0];
    const esc = (s) => String(s || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const line2 = [title, dept].filter(Boolean).join(' · ');
    const html = `<p style="margin:0"><b>${esc(name)}</b>${line2 ? `<br>${esc(line2)}` : ''}<br>BGC Engineering${phone ? ` · ${esc(phone)}` : ''}<br><a href="mailto:${esc(e)}">${esc(e)}</a></p>`;
    return { html, source: 'entra' };
  }

  // ------------------------------------------------------------ internals
  async _ticketNote(approval, { actorName, actorEmail, body, html = null, event, messageId }) {
    try {
      const entry = await prisma.ticketThreadEntry.create({
        data: {
          ticketId: approval.ticketId, workspaceId: approval.workspaceId, source: 'ticketpulse_user', eventType: 'note',
          actorName, actorEmail, authorType: 'system', incoming: false, isPrivate: true, visibility: 'private',
          bodyText: body, content: body, ...(html ? { bodyHtml: html } : {}), occurredAt: new Date(), mirrorState: null,
          rawPayload: { kind: 'approval_event', v: 1, event, messageId },
        },
      });
      if (messageId && entry?.id) await prisma.approvalMessage.update({ where: { id: messageId }, data: { threadEntryId: entry.id } }).catch(() => {});
    } catch (err) {
      logger.warn(`Approval conversation note write failed (non-fatal): ${err.message}`);
    }
  }

  /**
   * An INTERNAL question / comment (approvers + the agent; never the
   * requester) in the reply format (26 Oct 2026): the author's words and
   * signature, one grey hint, an "Internal" line, then the whole conversation
   * so far. Still one e-mail per person, each with its own reply token and
   * +ap plus-address Reply-To, exactly as before.
   */
  async _emailRecipients(approval, parts, message, { toList, ccList, authorName, authorRole }) {
    if (process.env.TP_SUPPRESS_APPROVAL_EMAIL === '1') return;
    const ticket = parts.ticket;
    if (!ticket) return;
    const from = { email: lc(message.authorEmail), name: authorName, role: authorRole };
    const mail = await this._internalMail(approval, parts, message, { from });
    const everyone = [...toList, ...ccList];
    for (const person of everyone) {
      const copied = everyone.filter((p) => p.email !== person.email).map((p) => String(p.name || p.email).trim().split(/\s+/)[0]);
      await this._sendInternal(approval, parts, message, person, { ...mail, from, copied, webLink: true });
    }
  }

  /** What every copy of an internal message shares: the author's signature and the history. */
  async _internalMail(approval, parts, message, { from }) {
    const { approvalHistory, requestNoteEntry, savedSignatureHtml } = await import('./approvalReplyMail.js');
    const [signatureHtml, history, ingest] = await Promise.all([
      from.role === 'requester' ? null : savedSignatureHtml(approval.workspaceId, from.email),
      approvalHistory({
        ticketId: parts.ticket.id, requestGroupId: message.requestGroupId, audience: 'internal',
        skip: (m) => m.id === message.id,
        reply: { text: message.bodyText, authorName: from.name, authorEmail: from.email },
        requestNote: requestNoteEntry(approval, parts.agent?.name || null),
      }),
      pickIngestMailbox(approval.workspaceId).catch(() => null),
    ]);
    return { signatureHtml, history, ingest };
  }

  /**
   * One internal e-mail to one person, with their own reply token (link +
   * +ap plus-address Reply-To). `decideUrl` adds "Decide on this request →"
   * for an approver who now has to decide. Never throws.
   */
  async _sendInternal(approval, parts, message, person, { from, signatureHtml, history, ingest, copied = [], decideUrl = null, webLink = false, subjectPrefix = '' }) {
    if (!mailable(person)) return false;
    const ticket = parts.ticket;
    try {
      const token = newToken();
      const plusKey = plusKeyFor(token);
      await prisma.approvalReplyToken.create({
        data: {
          workspaceId: approval.workspaceId, messageId: message.id, requestGroupId: message.requestGroupId,
          recipientEmail: person.email, tokenHash: hashToken(token), plusKey,
          expiresAt: new Date(Date.now() + REPLY_TOKEN_DAYS * 24 * 60 * 60 * 1000),
        },
      }).catch((err) => logger.warn(`Approval reply token write failed for ${person.email}: ${err.message}`));
      const replyUrl = webLink ? `${publicBaseUrl()}/approval-reply/${encodeURIComponent(token)}` : null;
      let replyTo = null;
      if (ingest?.address) {
        const [local, domain] = String(ingest.address).toLowerCase().split('@');
        if (local && domain) replyTo = `${local.replace(/\+.*$/, '')}+ap${plusKey}@${domain}`;
      }
      const body = renderApprovalMessageEmail({
        kind: message.kind, authorName: from.name, via: message.via,
        bodyHtml: message.bodyHtml, bodyText: message.bodyText, signatureHtml,
        replyUrl, canReplyByEmail: Boolean(replyTo), decideUrl,
        requesterName: parts.requester?.name || null, internalNote: true, copied,
      });
      const { replySubject, plainTextOf, viaTicketPulse } = await import('./approvalReplyMail.js');
      const { refPositionFor } = await import('./mailSubjectService.js');
      const { deliverTransactionalEmail } = await import('./transactionalEmailService.js');
      const sent = await deliverTransactionalEmail({
        workspaceId: approval.workspaceId, to: [person.email],
        subject: `${subjectPrefix}${replySubject(ticket.subject, ticketDisplayRef(ticket), await refPositionFor(ticket.workspaceId))}`,
        html: `${body}${history?.html || ''}`, text: `${plainTextOf(body)}${history?.text || ''}`, attachments: history?.attachments || [],
        label: subjectPrefix ? 'approval question reminder' : message.kind === 'answer' ? 'approval answer' : 'approval question',
        // `ticket` threads the mail under the ticket's conversation; only with
        // the plus-address, so a reply never falls back to the ticket's own
        // +tp address (a reply here answers the approval, not the ticket).
        replyTo, fromName: viaTicketPulse(from.name || from.email), ...(replyTo ? { ticket } : {}),
      });
      return Boolean(sent) && sent.sent !== false && sent.via !== 'none';
    } catch (err) {
      logger.warn(`Approval ${message.kind} e-mail to ${person.email} failed (non-fatal): ${err.message}`);
      return false;
    }
  }

  /**
   * QA 12-01: a reminder about an unanswered INTERNAL question, to one person
   * in its To — the same internal e-mail they got the first time (the asker's
   * words, signature and history) with a fresh reply token and "Reminder: "
   * before the subject. Returns whether it went. Never throws.
   */
  async sendQuestionReminder(approval, parts, question, person, { reminder = 1 } = {}) {
    if (process.env.TP_SUPPRESS_APPROVAL_EMAIL === '1') return false;
    if (!parts?.ticket || !person?.email || person.role === 'requester' || question?.audience !== 'internal') return false;
    try {
      const from = { email: lc(question.authorEmail), name: question.authorName || lc(question.authorEmail).split('@')[0], role: question.authorRole || 'approver' };
      const mail = await this._internalMail(approval, parts, question, { from });
      logger.info(`Approval question ${question.id}: reminder ${reminder} to ${person.email}`);
      return await this._sendInternal(approval, parts, question, person, { ...mail, from, webLink: true, subjectPrefix: 'Reminder: ' });
    } catch (err) {
      logger.warn(`Approval question ${question?.id} reminder e-mail failed (non-fatal): ${err.message}`);
      return false;
    }
  }

  /**
   * A requester-audience message as ONE e-mail in the ticket-reply format
   * (27 Oct 2026): the author's words and signature, a one-line hint, then
   * "Earlier in this conversation" with the ticket's own history. Threads
   * under the ticket's mail; the plus-address Reply-To brings every reply
   * back to this approval. Never throws.
   */
  async _emailAsReply(approval, parts, message, { toList: rawTo, ccList: rawCc, from, relayed = false, decideUrl = null }) {
    if (process.env.TP_SUPPRESS_APPROVAL_EMAIL === '1') return null;
    // An unattended requester is never addressed; when that empties To, the
    // first Cc'd person takes its place, as an agent reply does.
    let toList = (rawTo || []).filter(mailable);
    let ccList = (rawCc || []).filter(mailable);
    if (!toList.length && ccList.length) [toList, ccList] = [[ccList[0]], ccList.slice(1)];
    const ticket = parts.ticket;
    if (!ticket || !toList.length) return null;
    try {
      const ref = ticketDisplayRef(ticket);
      const first = (n) => String(n || '').trim().split(/\s+/)[0] || null;
      const token = newToken();
      const plusKey = plusKeyFor(token);
      await prisma.approvalReplyToken.create({
        data: {
          workspaceId: approval.workspaceId, messageId: message.id, requestGroupId: message.requestGroupId,
          recipientEmail: toList[0].email, tokenHash: hashToken(token), plusKey,
          expiresAt: new Date(Date.now() + REPLY_TOKEN_DAYS * 24 * 60 * 60 * 1000),
        },
      });
      const ingest = await pickIngestMailbox(approval.workspaceId).catch(() => null);
      let replyTo = null;
      if (ingest?.address) {
        const [local, domain] = String(ingest.address).toLowerCase().split('@');
        if (local && domain) replyTo = `${local.replace(/\+.*$/, '')}+ap${plusKey}@${domain}`;
      }

      const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      let html = message.bodyHtml
        ? (normalizeNoteHtmlForEmail(message.bodyHtml) || message.bodyHtml)
        : String(message.bodyText || '').split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
      let text = String(message.bodyText || '');
      // Staff sign their own words, as on a ticket reply; a relayed answer carries the sender's own.
      if (!relayed && from.role !== 'requester') {
        try {
          const sigModule = await import('./userSignatureService.js');
          const signature = await sigModule.getEnabledSignatureForSend(approval.workspaceId, from.email);
          if (signature && typeof sigModule.appendSignatureToEmail === 'function') ({ html, text } = sigModule.appendSignatureToEmail({ html, text }, signature));
          else if (signature?.html) html = `${html}<br>${signature.html}`;
        } catch { /* unsigned */ }
      }
      const requester = parts.requester;
      const others = [...toList, ...ccList].filter((p) => p.email !== requester?.email && p.email !== from.email);
      const copied = others.length ? others.map((p) => first(p.name) || p.email).join(', ') : null;
      let hint;
      if (message.kind === 'answer') {
        hint = `${first(from.name) || 'The requester'} answered${message.via === 'email' ? ' by e-mail' : ''}. Reply to this e-mail to add to the conversation.`;
      } else {
        hint = `Just reply to this e-mail to answer.${copied ? ` ${copied} ${others.length === 1 ? 'is' : 'are'} copied.` : ''}${message.kind === 'question' ? ' The request is on hold until then.' : ''}`;
      }
      const hintHtml = `<p style="font-family:Calibri,'Segoe UI',Arial,sans-serif;font-size:12.5px;line-height:18px;color:#6b7280;margin:22px 0 0;">${esc(hint)}</p>`;
      html += hintHtml;
      text += `\n\n${hint}`;
      // Only in the copy of an approver who still has to decide (sent to them alone).
      if (decideUrl) {
        html += `<p style="font-family:Calibri,'Segoe UI',Arial,sans-serif;font-size:13px;line-height:19px;margin:8px 0 0;"><a href="${esc(decideUrl)}" target="_blank" style="color:#1d4ed8;font-weight:600;text-decoration:none;">Decide on this request &rarr;</a></p>`;
        text += `\n\nDecide on this request: ${decideUrl}`;
      }

      // Earlier in this conversation: the request's own messages (never internal) + the ticket's history.
      const attachments = [];
      try {
        const prior = (await this.listForGroup(message.requestGroupId, { audience: 'requester' }))
          .filter((m) => m.id !== message.id && ['question', 'answer', 'comment'].includes(m.kind) && (m.bodyText || m.bodyHtml));
        const extra = prior.map((m) => ({
          actorName: m.author?.name || null, actorEmail: m.author?.email || null, occurredAt: m.createdAt,
          bodyHtml: m.bodyHtml || null, bodyText: m.bodyText || null, cc: m.cc || [],
        }));
        const { default: ticketService } = await import('./ticketService.js');
        const { createInlineBudget, inlineAttachments } = await import('./replyEmailPictures.js');
        // Requester-audience mail (QA 12-14 review round 2): its quoted history never takes a
        // picture kept with an internal note. Its own body is not inlined (markers stay text).
        const budget = createInlineBudget({ publicOnly: true });
        const quote = await ticketService._lastInboundQuote(ticket.id, null, {
          reply: { text: message.bodyText, authorName: from.name, authorEmail: from.email }, budget, extra,
        });
        if (quote) { html += quote.html; text += quote.text; }
        attachments.push(...inlineAttachments(budget));
      } catch (err) {
        logger.debug(`Approval reply quote skipped for ticket ${ticket.id}: ${err.message}`);
      }

      let fromName = from.name;
      if (relayed) fromName = `${from.name || from.email} via Ticket Pulse`;
      else {
        try {
          const { resolveReplyFromName } = await import('./workspaceEmailIdentityService.js');
          fromName = (await resolveReplyFromName(approval.workspaceId, from.name)) || from.name;
        } catch { /* keep the author's name */ }
      }
      const subject = `Re: ${String(ticket.subject || 'Your ticket').replace(/[\r\n]+/g, ' ').replace(/^\s*(re|fw|fwd)\s*:\s*/i, '').trim()} [${ref}]`;
      const { deliverTransactionalEmail } = await import('./transactionalEmailService.js');
      return await deliverTransactionalEmail({
        workspaceId: approval.workspaceId,
        to: toList.map((p) => p.email),
        cc: ccList.map((p) => p.email),
        subject, html, text, attachments,
        label: message.kind === 'answer' ? 'approval answer' : 'approval question',
        replyTo, fromName, ticket,
      });
    } catch (err) {
      logger.warn(`Approval ${message.kind} e-mail on ticket ${ticket.id} failed (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * An answer to a requester-audience question: whoever was on the question
   * but did not get the answer directly (a plain Reply, or the reply page)
   * receives it as the next e-mail in the conversation.
   */
  async _relayAnswer(approval, parts, question, answer, { email, name, role, seenBy = [] }) {
    const seen = new Set([lc(email), ...addressesOf(seenBy)]);
    const known = new Map([parts.requester, parts.agent, ...parts.approvers].filter(Boolean).map((p) => [p.email, p]));
    const wanted = [lc(question.authorEmail), ...(question.toEmails || []), ...(question.ccEmails || [])].map(lc);
    const people = [];
    for (const e of wanted) {
      if (!e || seen.has(e) || people.some((p) => p.email === e)) continue;
      const p = known.get(e) || (e === lc(question.authorEmail) && looksLikeEmail(e) ? { role: question.authorRole || 'approver', email: e, name: question.authorName || null } : null);
      if (p && mailable(p)) people.push(p);
    }
    if (!people.length) return null;
    // An approver who now has to decide gets the answer on their own, with a
    // link to decide (27 Oct 2026); everyone else shares one e-mail.
    const deciding = new Map();
    try {
      const open = await prisma.ticketApproval.findMany({
        where: { requestGroupId: question.requestGroupId, workspaceId: approval.workspaceId, status: 'pending' },
        select: { id: true, approverEmail: true, ticketId: true, workspaceId: true, status: true },
      });
      for (const r of open || []) if (r?.approverEmail && r.status === 'pending') deciding.set(lc(r.approverEmail), r);
    } catch (err) {
      logger.debug(`Open approver lookup skipped for ${question.requestGroupId}: ${err.message}`);
    }
    const from = { email, name, role };
    const solo = people.filter((p) => deciding.has(p.email));
    const shared = people.filter((p) => !deciding.has(p.email));
    if (solo.length) {
      const { default: ticketApprovalService } = await import('./ticketApprovalService.js');
      for (const p of solo) {
        let decideUrl = null;
        try { decideUrl = await ticketApprovalService.freshDecisionUrl(deciding.get(p.email)); } catch (err) { logger.warn(`Decision link for ${p.email} failed (non-fatal): ${err.message}`); }
        await this._emailAsReply(approval, parts, answer, { toList: [p], ccList: [], from, relayed: true, decideUrl });
      }
    }
    if (!shared.length) return null;
    const asker = shared.find((p) => p.email === lc(question.authorEmail));
    const toList = [asker || shared[0]];
    const ccList = shared.filter((p) => p !== toList[0]);
    return this._emailAsReply(approval, parts, answer, { toList, ccList, from, relayed: true });
  }

  /**
   * An answer to an INTERNAL question (26 Oct 2026, mirroring _relayAnswer):
   * every open approver who now has to decide gets the answer on their own,
   * with a fresh "Decide on this request →" link (the row reopens if a
   * question had parked it); the asker, when they no longer hold an open row
   * (e.g. Tier 1 after escalation), gets the answer too. Reply-format mail,
   * internal audience: the requester is never on it.
   */
  async _notifyApproversOfAnswer(approval, parts, question, answer, { name }) {
    if (process.env.TP_SUPPRESS_APPROVAL_EMAIL === '1') return;
    if (!parts.ticket) return;
    const { default: ticketApprovalService } = await import('./ticketApprovalService.js');
    const openRows = await prisma.ticketApproval.findMany({ where: { requestGroupId: question.requestGroupId, status: { in: OPEN_STATUSES } } });
    const known = new Map([parts.agent, ...parts.approvers].filter(Boolean).map((p) => [p.email, p]));
    const answerer = lc(answer.authorEmail);
    const requesterEmail = parts.requester?.email || null;
    const notified = new Set();
    const deciders = [];
    for (const row of openRows) {
      const email = lc(row.approverEmail);
      if (!looksLikeEmail(email) || email === answerer || notified.has(email)) continue;
      if (waitingOn(readConditions(row.conditions), row.status) === 'it') continue; // the technician is the asker; they hear it below
      notified.add(email);
      let decideUrl = null;
      try {
        ({ decisionUrl: decideUrl } = await ticketApprovalService.reopenWithFreshLink(row));
      } catch (err) {
        logger.warn(`Decision link for ${email} failed (non-fatal): ${err.message}`);
      }
      deciders.push({ person: known.get(email) || { role: 'approver', email, name: row.approverName || null }, decideUrl });
    }
    const others = [];
    const asker = lc(question.authorEmail);
    if (asker && !notified.has(asker) && asker !== answerer && asker !== requesterEmail && looksLikeEmail(asker)) {
      others.push(known.get(asker) || { role: question.authorRole || 'agent', email: asker, name: question.authorName || null });
    }
    if (!deciders.length && !others.length) return;
    const from = { email: answerer, name, role: answer.authorRole };
    const mail = await this._internalMail(approval, parts, answer, { from });
    for (const d of deciders) await this._sendInternal(approval, parts, answer, d.person, { ...mail, from, decideUrl: d.decideUrl });
    for (const p of others) await this._sendInternal(approval, parts, answer, p, { ...mail, from });
  }

  _broadcast(approval) {
    Promise.resolve().then(async () => {
      const { default: ticketApprovalService } = await import('./ticketApprovalService.js');
      const ticket = await prisma.ticket.findUnique({ where: { id: approval.ticketId }, select: { id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true } });
      if (ticket) ticketApprovalService._broadcast(ticket, 'approval');
    }).catch(() => {});
  }
}

export default new ApprovalConversationService();
export { ApprovalConversationService };
