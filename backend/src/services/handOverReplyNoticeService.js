/**
 * "The other team replied" (DS hand-over follow-ups, Nov 2026).
 *
 * A partner team's reply on a ticket handed over to it is filed as a private
 * note "Reply from <team>" and changes nothing else (no reopen, no "Requester
 * replied"). Nobody was told, so a "this is not ours, send it back" from the
 * other team could sit on a closed ticket. Now the agent who handed it over
 * (`tickets.handed_over_by`) gets a short internal e-mail with the ticket link
 * and an excerpt of the reply.
 *
 * - The same transport as the other agent notices (park wake, ready to close,
 *   @mentions): sendTransactionalEmail, sender name "Ticket Pulse
 *   Notifications" (label below). Only the hander is on it: never the partner
 *   address, never the requester. No ticket threading headers, so the notice
 *   does not join the requester's conversation in anyone's mailbox. Reply-To
 *   is the hander, and the subject carries no ticket number, so an answer to
 *   the notice never lands on the ticket.
 * - Not for automatic mail: the caller passes `automatic` (the loop check's
 *   reason, 'helpdesk_ack' from utils/helpdeskAck.js, or 'machine_sender').
 *   The note is filed either way.
 * - Skipped when nobody handed it over, or that address is not an active agent
 *   of the ticket's workspace.
 * - Once per inbound Message-ID: an 'alert_sent' activity row (kind
 *   'handover_reply') records each notice; a SENT one carries the key that is
 *   checked first (a failed one does not, so a later copy can retry). An
 *   in-process set covers two copies of one mail arriving together.
 *
 * Never throws: a notice must never cost the reply.
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import ticketActivityRepository from './ticketActivityRepository.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import { ticketLinkUrl } from '../utils/ticketLink.js';
import { resolvePublicBaseUrl } from '../utils/publicBaseUrl.js';
import { escapeHtml, replyHint, replyLink } from './approvalEmailTemplate.js';

export const HANDOVER_REPLY_NOTICE_LABEL = 'hand-over reply notice';
export const HANDOVER_REPLY_ACTIVITY_KIND = 'handover_reply';
export const EXCERPT_CHARS = 500;

const inFlight = new Set();
const bare = (value) => {
  const match = String(value || '').match(/[^\s<>"',;]+@[^\s<>"',;]+/);
  return match ? match[0].toLowerCase() : '';
};

/** About `max` characters of the reply as one plain paragraph run, cut at a word. */
export function replyExcerpt(text, max = EXCERPT_CHARS) {
  const paragraphs = String(text || '').replace(/\r\n?/g, '\n').split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const flat = paragraphs.join('\n\n');
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The notice's subject and HTML. Pure. */
export function renderHandOverReplyNotice({
  teamLabel, ref, subject, appUrl, excerpt, workspaceName = null, requesterName = null,
}) {
  const team = String(teamLabel || 'The other team').trim();
  const about = String(subject || '').replace(/[\r\n]+/g, ' ').trim();
  const whose = String(workspaceName || '').trim() || 'your team';
  const requester = String(requesterName || '').trim();
  const font = 'font-family:Calibri,\'Segoe UI\',Arial,sans-serif;font-size:14.5px;line-height:21px;color:#111827;';
  const quote = excerpt
    ? `<div style="margin:0;padding:2px 0 2px 12px;border-left:3px solid #d1d5db;color:#374151;">${
      excerpt.split(/\n{2,}/).map((p) => `<p style="margin:0 0 8px;">${escapeHtml(p)}</p>`).join('')}</div>`
    : '';
  const html = `<div style="${font}">`
    // DS hand-over relay (Dec 2026): the requester's reply-all that still copied the team.
    + (requester
      ? `<p style="margin:0 0 14px;">${escapeHtml(requester)} replied on ${escapeHtml(ref)}${about ? ` (${escapeHtml(about.slice(0, 160))})` : ''} after it was handed over to ${escapeHtml(team)} (the team was copied). `
      : `<p style="margin:0 0 14px;">${escapeHtml(team)} replied on ${escapeHtml(ref)}${about ? ` (${escapeHtml(about.slice(0, 160))})` : ''} after you handed it over. `)
    + `It's on the ticket as a note: open it to see whether it needs ${escapeHtml(whose)} again.</p>`
    + quote
    + '</div>'
    + replyLink('Open the ticket', appUrl)
    + replyHint(`You get this because you handed ${escapeHtml(ref)} over to ${escapeHtml(team)}. `
      + `Only you get this e-mail; ${escapeHtml(team)} and the requester do not. Answer from the ticket, not by replying here.`);
  // The subject names no ticket number (the ref is in the body and the link):
  // a reply to this notice that reached a mailbox must not thread onto the
  // ticket by its subject (the [TP-n] / FreshService-number rungs).
  const subjectWords = about.replace(/\[[^\]]*\]/g, ' ').replace(/\bTP-\d+\b/gi, ' ').replace(/#\d+/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    subject: `${requester || team} replied on a ticket you handed over${subjectWords ? `: ${subjectWords}` : ''}`.slice(0, 250),
    html,
  };
}

async function alreadyTold(ticketId, key) {
  const row = await prisma.ticketActivity.findFirst({
    where: { ticketId, activityType: 'alert_sent', details: { path: ['handoverReplyKey'], equals: key } },
    select: { id: true },
  });
  return Boolean(row);
}

async function requesterEmailOf(ticket) {
  if (ticket?.requester?.email) return bare(ticket.requester.email);
  if (!ticket?.requesterId) return '';
  const row = await prisma.requester.findUnique({ where: { id: ticket.requesterId }, select: { email: true } }).catch(() => null);
  return bare(row?.email);
}

/**
 * Tell the agent who handed `ticket` over that `team` replied (`entry` is the
 * note just filed, `email` the inbound mail, `text` what they wrote as plain
 * text). Returns { sent, reason?, to? }.
 */
export async function notifyHanderOfPartnerReply({
  ticket, entry = null, email = {}, team = {}, text = '', automatic = null, requesterName = null,
} = {}) {
  const ref = ticketDisplayRef(ticket);
  try {
    if (automatic) {
      logger.info(`${ref}: reply from ${email.from} (${team.label}) is automatic (${automatic}); the agent who handed it over is not e-mailed`);
      return { sent: false, reason: 'automatic', automatic };
    }
    const handerAddress = bare(ticket?.handedOverBy);
    if (!handerAddress) return { sent: false, reason: 'no_hander' };

    // Never to the other team or the requester, even if one of them handed it over.
    const partnerSide = new Set([bare(email.from), bare(email.onBehalfOf?.email), bare(team.email)].filter(Boolean));
    if (partnerSide.has(handerAddress)) return { sent: false, reason: 'hander_is_partner' };
    if (handerAddress === await requesterEmailOf(ticket)) return { sent: false, reason: 'hander_is_requester' };

    const hander = await prisma.technician.findFirst({
      where: { workspaceId: ticket.workspaceId, isActive: true, email: { equals: handerAddress, mode: 'insensitive' } },
      select: { id: true, name: true, email: true },
    });
    if (!hander?.email) return { sent: false, reason: 'hander_inactive' };

    const key = String(email.internetMessageId || '').trim() || (entry?.id ? `entry:${entry.id}` : '');
    if (!key) return { sent: false, reason: 'no_message_id' };
    const flightKey = `${ticket.id}\u0000${key}`;
    if (inFlight.has(flightKey)) return { sent: false, reason: 'duplicate' };
    inFlight.add(flightKey);
    try {
      if (await alreadyTold(ticket.id, key)) return { sent: false, reason: 'duplicate' };

      const base = resolvePublicBaseUrl({ warn: (m) => logger.warn(m) });
      const workspace = await prisma.workspace.findUnique({ where: { id: ticket.workspaceId }, select: { name: true } }).catch(() => null);
      const { subject, html } = renderHandOverReplyNotice({
        teamLabel: team.label, ref, subject: ticket.subject, appUrl: ticketLinkUrl(base, ticket),
        excerpt: replyExcerpt(text), workspaceName: workspace?.name || null, requesterName,
      });
      const { sendTransactionalEmail } = await import('./transactionalEmailService.js');
      const result = await sendTransactionalEmail({
        workspaceId: ticket.workspaceId,
        to: [String(hander.email).toLowerCase()],
        subject,
        html,
        label: HANDOVER_REPLY_NOTICE_LABEL,
        // A reply goes back to the hander, never into the ticket mailbox.
        replyTo: String(hander.email).toLowerCase(),
        // The ticket's team mailbox sends it; no threading with the requester's conversation.
        mailboxTicket: { workspaceId: ticket.workspaceId, groupId: ticket.groupId ?? null, internalGroupId: ticket.internalGroupId ?? null },
      });
      const sent = result?.sent === true;
      const who = hander.name || hander.email;
      await ticketActivityRepository.create({
        ticketId: ticket.id,
        activityType: 'alert_sent',
        performedBy: 'Ticket Pulse',
        performedAt: new Date(),
        details: {
          sentence: sent
            ? `${who} was told by e-mail that ${requesterName ? `${requesterName} (the requester)` : team.label} replied (they handed the ticket over)`
            : `${who} could not be told by e-mail that ${team.label} replied`,
          kind: HANDOVER_REPLY_ACTIVITY_KIND,
          technicianId: hander.id,
          technicianName: hander.name || null,
          teamLabel: team.label || null,
          channels: sent
            ? { sent: ['email'], failed: [], queued: [] }
            : { sent: [], failed: [{ channel: 'email', error: String(result?.error || result?.reason || 'not sent').slice(0, 300) }], queued: [] },
          // The once-only key only on a sent notice: a later copy of the mail may retry a failed one.
          ...(sent ? { handoverReplyKey: key } : { handoverReplyKeyFailed: key }),
          ...(entry?.id ? { entryId: entry.id } : {}),
          actorKind: 'system',
        },
      }).catch((err) => logger.warn(`${ref}: hand-over reply notice not recorded (non-fatal): ${err.message}`));
      logger.info(`${ref}: reply from ${team.label} ${sent ? `e-mailed to ${hander.email}` : `not e-mailed to ${hander.email} (${result?.error || result?.reason || 'unknown'})`}`);
      return { sent, to: hander.email, ...(sent ? {} : { reason: result?.error || result?.reason || 'not_sent' }) };
    } finally {
      inFlight.delete(flightKey);
    }
  } catch (err) {
    logger.warn(`${ref}: hand-over reply notice failed (non-fatal): ${err.message}`);
    return { sent: false, reason: 'error', error: err.message };
  }
}

export default { notifyHanderOfPartnerReply, renderHandOverReplyNotice, replyExcerpt, HANDOVER_REPLY_NOTICE_LABEL };
