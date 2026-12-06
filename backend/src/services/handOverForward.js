/**
 * The body of a hand-over forward (DS hand-over relay, Dec 2026). Pure: no
 * database, no sending — ticketService._handOverForwardHtml feeds it, and a
 * script can call it to render samples.
 *
 * Shape (what Outlook does when you forward a whole conversation):
 *   1. the agent's note to the team (if any);
 *   2. EVERY public message of the conversation, newest first, each under an
 *      Outlook-style header block — From, Sent (Pacific long date), To, Cc
 *      (left out when empty), Subject — in the top-border quote style;
 *   3. the ORIGINAL request last (the ticket's description) under its own
 *      header: From the requester, Sent when the ticket was created, To the
 *      mailbox it came in to, Cc the original Cc.
 *
 * Which entries are "public messages" (isPublicConversationMessage):
 *   - not private (isPrivate / visibility 'private') — internal notes, forwards,
 *     the hand-over entry itself, "Reply to <name>", partner-team notes;
 *   - with a body;
 *   - a real conversation message: eventType reply / public_reply /
 *     customer_reply / original_email, or any mail that came in
 *     (source 'email_inbound') — the requester's and Cc'd people's mail in,
 *     and agents' replies out;
 *   - NOT a system or activity line: eventType activity, status_event,
 *     assignment_event, group_event, approval_message, note, private_note,
 *     forward, handover; source 'freshservice_activity'; authorType 'system';
 *   - NOT an automated notice Ticket Pulse sent itself: a workflow e-mail
 *     recorded on the ticket (rawPayload.kind 'workflow_email', authorType
 *     'system').
 *
 * The description is shown once: the "Original email" entry (eventType
 * original_email) IS the description on a mail-born ticket, so it is not
 * repeated as a message (its To/Cc feed the original header instead), and
 * neither is another entry with the same Message-ID, or one from the
 * requester within two minutes of the ticket's creation saying the same thing.
 *
 * Size guard: no cap on the number of messages, but when the e-mail would
 * pass `maxChars` the newest messages that fit stay inline, then the line
 * "Earlier messages are in the attached file", then the original request; the
 * whole conversation rides as an .html attachment (held to `maxFileBytes`:
 * the oldest messages leave the file first if it would not fit, and then the
 * line says "The attached file has the latest N messages; older ones are on
 * the ticket."). With no room for a file the line says the earlier messages
 * are on the ticket. Never throws
 * for a long thread.
 */
import sanitizeHtml from 'sanitize-html';
import { EMAIL_SANITIZE_OPTIONS } from './notificationWorkflowSignatureService.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';

export const FORWARD_BLOCK_CAP = 20000;
// Inline budget for a hand-over forward: below the reply lane's 400,000
// character limit (ticketService MAX_BODY_CHARS), leaving room for the
// workspace's own wrapping.
export const HAND_OVER_INLINE_CAP = 300000;
// One file's e-mail limit (ticketService MAIL_FILE_BYTES).
export const HAND_OVER_FILE_BYTES = 3 * 1024 * 1024;
// A message's body inside the attached file may be longer than inline.
const FILE_BLOCK_CAP = 100000;
const QUOTE_STYLE = 'border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0 0 0';
const DESCRIPTION_TWIN_MS = 2 * 60 * 1000;

export const escapeForwardText = (s) => String(s || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

/**
 * The standard opening of a hand-over forward (agreed with the partner team,
 * Dec 2026): who it is for, that the people on the thread were told (only when
 * the requester notice really goes out), and where to reply. It names no agent:
 * the hand-over route was agreed between the teams. The agent's own note, if
 * any, follows under "Note from IT:".
 */
export function handOverOpeningHtml({
  teamLabel = '', requesterName = '', requesterNotified = false, agentNoteHtml = '',
} = {}) {
  const esc = escapeForwardText;
  const team = String(teamLabel || '').trim() || 'team';
  const first = String(requesterName || '').trim().split(/\s+/)[0] || '';
  const who = /^[\p{L}][\p{L}'.-]*$/u.test(first) ? first : 'The requester';
  const li = (text) => `<li style="margin:0 0 4px 0;">${text}</li>`;
  const bullets = [
    requesterNotified ? li(`${esc(who)} and everyone on the thread have been told you'll be in touch.`) : '',
    li("Please reply to them directly; there's no need to copy IT."),
  ].join('');
  return '<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt;line-height:1.45;color:#1F2937;margin:0 0 14px 0;">'
    + `<p style="margin:0 0 10px 0;">Hi ${esc(team)},</p>`
    + '<p style="margin:0 0 10px 0;">This request falls under your area, so IT has passed it to you.</p>'
    + `<ul style="margin:0 0 10px 18px;padding:0;">${bullets}</ul>`
    + (agentNoteHtml ? `<p style="margin:0 0 4px 0;"><b>Note from IT:</b></p><div style="margin:0 0 10px 0;">${agentNoteHtml}</div>` : '')
    + '<p style="margin:0;">The full conversation is below, newest first.</p>'
    + '</div>';
}

/**
 * "Friday, November 27, 2026 9:14 AM Pacific" — the Sent line of a hand-over's
 * header blocks (Outlook's shape, always BC Pacific time). '' for a missing or
 * bad date.
 */
export function formatPacificLong(value) {
  const at = value ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) return '';
  const text = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Vancouver',
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(at);
  // en-US puts "at" (newer ICU) or ", " before the time; Outlook writes a space.
  return `${text.replace(/,? at /, ' ').replace(/(\d{4}), (\d)/, '$1 $2')} Pacific`;
}

/**
 * One message of a forwarded thread as e-mail HTML (QA 11-16 #1). The stored
 * HTML is sanitized with the same allowlist the reply lane uses and capped
 * (never cut inside a tag); entries with no HTML fall back to escaped text.
 */
export function forwardBlockHtml(html, text, cap = FORWARD_BLOCK_CAP) {
  const clean = html ? sanitizeHtml(String(html), EMAIL_SANITIZE_OPTIONS).trim() : '';
  if (clean) {
    if (clean.length <= cap) return clean;
    let cut = clean.slice(0, cap);
    if (cut.lastIndexOf('<') > cut.lastIndexOf('>')) cut = cut.slice(0, cut.lastIndexOf('<'));
    return `${cut}<p>[…]</p>`;
  }
  // Plain text keeps its 4,000-character cap; the attached file (a bigger cap) gets more.
  const plain = String(text || '').slice(0, cap > FORWARD_BLOCK_CAP ? cap : 4000);
  return plain ? escapeForwardText(plain).replace(/\n/g, '<br/>') : '';
}

const lc = (v) => String(v || '').trim().toLowerCase();
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);
const bare = (v) => {
  const m = String(v || '').match(/[^\s<>"',;]+@[^\s<>"',;]+/);
  return m ? m[0].toLowerCase() : '';
};
const normText = (v) => String(v || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim()
  .toLowerCase();
const timeOf = (v) => {
  const t = v ? new Date(v).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
};

const CONVERSATION_EVENT_TYPES = new Set(['reply', 'public_reply', 'customer_reply', 'original_email']);
const NOT_MESSAGE_EVENT_TYPES = new Set([
  'activity', 'status_event', 'assignment_event', 'group_event', 'approval_message',
  'note', 'private_note', 'forward', 'handover',
]);

/** Is this thread entry a public conversation message? (The rule is in the header.) */
export function isPublicConversationMessage(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.isPrivate === true || lc(entry.visibility) === 'private') return false;
  if (!String(entry.bodyHtml || entry.bodyText || entry.content || '').trim()) return false;
  if (lc(entry.authorType) === 'system') return false;
  if (obj(entry.rawPayload).kind === 'workflow_email') return false;
  if (entry.source === 'freshservice_activity') return false;
  const type = lc(entry.eventType);
  if (NOT_MESSAGE_EVENT_TYPES.has(type)) return false;
  return CONVERSATION_EVENT_TYPES.has(type) || entry.source === 'email_inbound';
}

/** "Name <a@b>" when the name is known, else the address (escaped). */
function personHtml(address, names) {
  const email = bare(address);
  if (!email) return '';
  const name = names.get(email);
  return name && lc(name) !== email ? `${escapeForwardText(name)} &lt;${escapeForwardText(email)}&gt;` : escapeForwardText(email);
}

function peopleLine(addresses, names) {
  const seen = new Set();
  const out = [];
  for (const raw of list(addresses)) {
    const email = bare(raw);
    if (!email || seen.has(email)) continue;
    seen.add(email);
    out.push(personHtml(email, names));
  }
  return out.join('; ');
}

function headerBlock({
  from, sent, to, cc, subject,
}) {
  const lines = [
    from ? `<b>From:</b> ${from}` : null,
    sent ? `<b>Sent:</b> ${escapeForwardText(sent)}` : null,
    to ? `<b>To:</b> ${to}` : null,
    cc ? `<b>Cc:</b> ${cc}` : null,
    `<b>Subject:</b> ${escapeForwardText(subject || '(no subject)')}`,
  ].filter(Boolean);
  return `<div style="${QUOTE_STYLE}"><p>${lines.join('<br/>')}</p></div>`;
}

/**
 * The messages the forward relays, oldest-first input in any order: public
 * conversation messages without the description's twins, newest first.
 * Returns { messages, originalEntry }.
 */
export function handOverMessages(ticket, entries = []) {
  const all = list(entries).filter(isPublicConversationMessage);
  const originals = all.filter((e) => lc(e.eventType) === 'original_email')
    .sort((a, b) => timeOf(a.occurredAt) - timeOf(b.occurredAt) || Number(a.id || 0) - Number(b.id || 0));
  const originalEntry = originals[0] || null;
  const originalIds = new Set(originals.map((e) => e.emailMessageId).filter(Boolean));
  const requesterEmail = bare(ticket?.requester?.email);
  const created = timeOf(ticket?.createdAt);
  const description = normText(ticket?.descriptionText || ticket?.description || '');
  const sameAsDescription = (e) => {
    if (!description || !requesterEmail || bare(e.actorEmail) !== requesterEmail) return false;
    if (!created || Math.abs(timeOf(e.occurredAt) - created) > DESCRIPTION_TWIN_MS) return false;
    const text = normText(e.bodyText || e.content || e.bodyHtml);
    if (!text) return false;
    const [shorter, longer] = text.length <= description.length ? [text, description] : [description, text];
    return shorter === longer || (shorter.length >= 40 && longer.includes(shorter));
  };
  const seenIds = new Set();
  const messages = [];
  for (const e of all) {
    if (lc(e.eventType) === 'original_email') continue;
    if (e.emailMessageId && originalIds.has(e.emailMessageId)) continue;
    if (e.emailMessageId) {
      if (seenIds.has(e.emailMessageId)) continue;
      seenIds.add(e.emailMessageId);
    }
    if (sameAsDescription(e)) continue;
    messages.push(e);
  }
  messages.sort((a, b) => timeOf(b.occurredAt) - timeOf(a.occurredAt) || Number(b.id || 0) - Number(a.id || 0));
  return { messages, originalEntry };
}

function nameMap(ticket, entries) {
  const names = new Map();
  const add = (email, name) => {
    const key = bare(email);
    const value = String(name || '').trim();
    if (key && value && !value.includes('@') && !names.has(key)) names.set(key, value);
  };
  add(ticket?.requester?.email, ticket?.requester?.name);
  for (const e of list(entries)) add(e?.actorEmail, e?.actorName);
  return names;
}

function messageBlock(e, { ticket, names, formatDate, renderBody, cap }) {
  const raw = obj(e.rawPayload);
  const email = bare(e.actorEmail);
  const name = String(e.actorName || '').trim();
  const from = email
    ? (name && lc(name) !== email ? `${escapeForwardText(name)} &lt;${escapeForwardText(email)}&gt;` : escapeForwardText(email))
    : escapeForwardText(name || 'Unknown');
  return headerBlock({
    from,
    sent: e.occurredAt ? formatDate(e.occurredAt) : '',
    to: peopleLine(raw.to_emails, names),
    cc: peopleLine(raw.cc_emails, names),
    subject: raw.subject || ticket?.subject,
  }) + `<div>${renderBody(e.bodyHtml, e.bodyText || e.content, cap)}</div>`;
}

function originalBlock({
  ticket, originalEntry, descriptionHtml, toAddress, names, formatDate, renderBody, cap,
}) {
  const raw = obj(originalEntry?.rawPayload);
  const requester = ticket?.requester || null;
  const requesterEmail = bare(requester?.email);
  let from = '';
  if (requester) {
    from = requesterEmail && requester.name
      ? `${escapeForwardText(requester.name)} &lt;${escapeForwardText(requesterEmail)}&gt;`
      : escapeForwardText(requester.name || requesterEmail || '');
  }
  // To: who the original mail went to when we stored it, else the mailbox it came in to.
  const toList = list(raw.to_emails).length ? raw.to_emails : (toAddress ? [toAddress] : []);
  // Cc: the original mail's Cc when we stored it, else the ticket's Cc.
  const ccList = list(raw.cc_emails).length ? raw.cc_emails : list(ticket?.ccEmails);
  const body = descriptionHtml
    || (originalEntry ? renderBody(originalEntry.bodyHtml, originalEntry.bodyText || originalEntry.content, cap) : '');
  return headerBlock({
    from,
    sent: ticket?.createdAt ? formatDate(ticket.createdAt) : '',
    to: peopleLine(toList, names),
    cc: peopleLine(ccList, names),
    subject: ticket?.subject,
  }) + (body ? `<div>${body}</div>` : '');
}

const byteLength = (s) => Buffer.byteLength(String(s || ''), 'utf8');

function fileDocument(ticket, blocks, original, omitted) {
  const ref = (() => { try { return ticketDisplayRef(ticket); } catch { return ''; } })();
  const title = `${ref ? `${ref} — ` : ''}${ticket?.subject || 'Conversation'}`;
  return '<!doctype html><html><head><meta charset="utf-8"/>'
    + `<title>${escapeForwardText(title)}</title></head>`
    + '<body style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.45;">'
    + `<h1 style="font-size:16px;">${escapeForwardText(title)}</h1>`
    + `<p>The whole conversation, newest message first; the original request is last.</p>${blocks.join('')}`
    + (omitted ? `<p><i>${omitted} older message${omitted === 1 ? ' is' : 's are'} not in this file (too large); they are on the ticket.</i></p>` : '')
    + `${original}</body></html>`;
}

/**
 * Build the hand-over forward. Returns
 *   { html, attachment, messageCount, inlineCount }
 * `attachment` is null, or { name, contentType: 'text/html', content } (a
 * string; the caller base64-encodes it) when the conversation did not fit.
 *
 * ticket          { subject, createdAt, description, descriptionText, ccEmails, requester: { name, email }, nativeNumber… }
 * entries         the ticket's thread entries (any order)
 * noteBlock       the agent's note as HTML ('' for none)
 * descriptionHtml the original request's body as HTML (null: the original_email entry's body)
 * toAddress       the mailbox the request came in to
 * formatDate      date → "Sent" text (default: Pacific long date)
 * renderBody      (html, text, cap) → HTML (default: forwardBlockHtml)
 * maxChars        inline budget (default HAND_OVER_INLINE_CAP)
 * maxFileBytes    room for the attached file (default HAND_OVER_FILE_BYTES; 0 = no file)
 */
export function buildHandOverForwardHtml({
  ticket = {}, entries = [], noteBlock = '', descriptionHtml = null, toAddress = '',
  formatDate = formatPacificLong, renderBody = forwardBlockHtml,
  maxChars = HAND_OVER_INLINE_CAP, maxFileBytes = HAND_OVER_FILE_BYTES,
} = {}) {
  const { messages, originalEntry } = handOverMessages(ticket, entries);
  const names = nameMap(ticket, entries);
  const ctx = { ticket, names, formatDate, renderBody };
  const blocks = messages.map((e) => messageBlock(e, { ...ctx, cap: FORWARD_BLOCK_CAP }));
  const original = originalBlock({
    ...ctx, originalEntry, descriptionHtml, toAddress, cap: FORWARD_BLOCK_CAP,
  });
  const note = noteBlock || '';
  const full = [note, ...blocks, original].join('');
  if (full.length <= maxChars) {
    return { html: full, attachment: null, messageCount: messages.length, inlineCount: messages.length };
  }

  // Too long: the full conversation goes as a file (the oldest messages leave
  // the file first when even that would not fit).
  let attachment = null;
  let fileKept = 0;
  if (Number(maxFileBytes) > 0) {
    const fileBlocks = messages.map((e) => messageBlock(e, { ...ctx, cap: FILE_BLOCK_CAP }));
    const fileOriginal = originalBlock({
      ...ctx, originalEntry, descriptionHtml, toAddress, cap: FILE_BLOCK_CAP,
    });
    let kept = fileBlocks.length;
    let doc = fileDocument(ticket, fileBlocks, fileOriginal, 0);
    while (byteLength(doc) > maxFileBytes && kept > 0) {
      // Drop the oldest quarter at a time (the list is newest first).
      kept = Math.max(0, kept - Math.max(1, Math.ceil(kept / 4)));
      doc = fileDocument(ticket, fileBlocks.slice(0, kept), fileOriginal, fileBlocks.length - kept);
    }
    if (byteLength(doc) <= maxFileBytes) {
      let ref = '';
      try { ref = ticketDisplayRef(ticket) || ''; } catch { ref = ''; }
      const safe = String(ref || 'ticket').replace(/[^A-Za-z0-9_-]+/g, '-');
      attachment = { name: `${safe}-conversation.html`, contentType: 'text/html', content: doc };
      fileKept = kept;
    }
  }
  let noticeText = 'Earlier messages are left out to keep this e-mail within the size limit; they are on the ticket.';
  if (attachment) {
    // The file itself may have had to leave the oldest messages out.
    noticeText = fileKept < messages.length
      ? `The attached file has the latest ${fileKept} message${fileKept === 1 ? '' : 's'}; older ones are on the ticket.`
      : 'Earlier messages are in the attached file.';
  }
  const notice = `<p style="margin:12px 0;"><i>${noticeText}</i></p>`;
  let room = maxChars - note.length - original.length - notice.length;
  const inline = [];
  for (const block of blocks) {
    if (block.length > room) break;
    inline.push(block);
    room -= block.length;
  }
  return {
    html: [note, ...inline, notice, original].join(''),
    attachment,
    messageCount: messages.length,
    inlineCount: inline.length,
    ...(attachment ? { fileMessageCount: fileKept } : {}),
  };
}

export default {
  buildHandOverForwardHtml, handOverMessages, isPublicConversationMessage, forwardBlockHtml, formatPacificLong, escapeForwardText,
};
