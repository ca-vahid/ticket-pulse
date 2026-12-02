/**
 * Reference numbers in a mail (2 Dec 2026): invoice, order and PO numbers in
 * the subject and the first ~2 KB of the body text.
 *
 * Two uses, both in mail intake (mailboxIngestService):
 *   - The burst guard: an invoicing platform sends ONE mail per invoice, all
 *     with the same subject ("New Invoice from <vendor>"), several within
 *     minutes. Each carries its own invoice number in the body, so a mail
 *     whose numbers none of the burst's earlier mails carried is a new
 *     invoice, not a repeat (distinctReference). Numbers compare by digits
 *     here, so a repeat is never mistaken for a new invoice.
 *   - Repeat reminders: a reminder for an invoice that already has a ticket
 *     (sameInvoiceThreadVerdict, pickSameInvoiceTicket). Strict: every
 *     invoice number on the mail must be on the ticket, compared as whole
 *     tokens (INV-100001 is not PO-100001), and the mail must answer a
 *     message already on that ticket.
 *
 * Pure (no imports, no I/O): the read-only replay probe keeps a copy of this
 * logic and must stay identical to it.
 *
 * Shapes recognised (case-insensitive), with their kind:
 *   invoice  INV-100001, INV100001, "Invoice #100002", "invoice no. 100003",
 *            "Invoice number: A-100004", "Invoice: ABC-X100005", "nº 300003"
 *   order    PO-100006, "PO 100007", "Order #100008", "Purchase order 100009"
 *   receipt  "Receipt #100010"
 * A reference has at least four digits. Not references: a year (2026), a
 * month (2026-11), a date (2026-12-01, 01-12-2026, 20261201), and a number
 * that is the whole part of an amount (1234.56). Tokens are uppercase letters
 * and digits ("INV100001", "300003").
 */

export const REFERENCE_BODY_HEAD = 2048;
export const REFERENCE_HTML_MAX = 100 * 1024;
export const REFERENCE_MIN_DIGITS = 4;
const MAX_REFERENCES = 20;

// The identifier after a keyword: an optional short prefix ("ABC-"), up to four letters, an optional
// dash, then digits (dashes allowed inside): 100002, A-100004, INV-100001, ABC-X100005.
const ID = String.raw`((?:[a-z]{1,6}-)?[a-z]{0,4}-?\d[\d-]*\d)`;
// Between the keyword and the identifier: "#", "no.", "nº", "number", ":" in any sensible mix.
const SEP = String.raw`[\s:.#-]*(?:(?:n[º°o]|num(?:ber)?|nbr)\.?[\s:.#-]*)?`;
// Abbreviations stand on their own ("INV-1234", "PO 1234"), never inside a word ("invest 1234").
const CODE_RE = new RegExp(String.raw`(?<![a-z0-9])(inv|po|p\.o\.)(?![a-z])${SEP}${ID}(?![a-z0-9])`, 'gi');
const WORD_RE = new RegExp(String.raw`(?<![a-z])(invoice|purchase\s+order|order|receipt)(?![a-z])${SEP}${ID}(?![a-z0-9])`, 'gi');
// The numero sign alone ("(nº 300003)", "N° 12345").
const NUMERO_RE = new RegExp(String.raw`(?<![a-z0-9])n[º°]\.?\s*${ID}(?![a-z0-9])`, 'gi');
// What follows a number that is the whole part of an amount: "1234.56", "1234,56".
const AMOUNT_TAIL = /^[.,]\d{1,2}(?!\d)/;

function digitsOf(token) {
  return String(token || '').replace(/\D/g, '');
}

function isReferenceId(id, after = '') {
  const digits = digitsOf(id);
  if (digits.length < REFERENCE_MIN_DIGITS) return false;
  if (AMOUNT_TAIL.test(after)) return false; // 1234.56: an amount
  const bare = String(id).replace(/^[a-z]+-?/i, '');
  if (/^(19|20)\d{2}$/.test(bare)) return false; // a year
  if (/^(19|20)\d{2}-(0?[1-9]|1[0-2])$/.test(bare)) return false; // a month (2026-11)
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(bare) || /^\d{1,2}-\d{1,2}-\d{4}$/.test(bare)) return false; // a date
  if (/^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(bare)) return false; // a date (20261201)
  return true;
}

function normalise(token) {
  return String(token || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const BLOCK_TAGS = ['script', 'style', 'head'];

/** Next `<tag` that really opens that element (not `<header` for `<head`), from `from`; -1 when none. */
function nextOpen(lower, tag, from) {
  let at = lower.indexOf(`<${tag}`, from);
  while (at !== -1) {
    const c = lower.charAt(at + tag.length + 1);
    if (c === '>' || c === '/' || c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '') return at;
    at = lower.indexOf(`<${tag}`, at + 1);
  }
  return -1;
}

/** <script>, <style> and <head> blocks removed with forward scanning only; an unclosed block drops the rest. */
function dropBlocks(html) {
  const lower = html.toLowerCase();
  const next = BLOCK_TAGS.map((t) => nextOpen(lower, t, 0));
  let out = '';
  let i = 0;
  while (i < html.length) {
    let k = -1;
    for (let t = 0; t < BLOCK_TAGS.length; t += 1) {
      if (next[t] !== -1 && next[t] < i) next[t] = nextOpen(lower, BLOCK_TAGS[t], i);
      if (next[t] !== -1 && (k === -1 || next[t] < next[k])) k = t;
    }
    if (k === -1) { out += html.slice(i); break; }
    out += html.slice(i, next[k]);
    const close = lower.indexOf(`</${BLOCK_TAGS[k]}`, next[k]);
    if (close === -1) break;
    const end = lower.indexOf('>', close);
    i = end === -1 ? html.length : end + 1;
  }
  return out;
}

/** Tags out, by scanning: `<br>` and block ends become line breaks, anything else a space. An unclosed `<` ends the text. */
function dropTags(html) {
  let out = '';
  let i = 0;
  while (i < html.length) {
    const open = html.indexOf('<', i);
    if (open === -1) { out += html.slice(i); break; }
    out += html.slice(i, open);
    const close = html.indexOf('>', open);
    if (close === -1) break;
    const tag = html.slice(open + 1, Math.min(close, open + 12)).toLowerCase();
    out += /^(br|\/p|\/div|\/tr|\/td|\/li|\/h\d)\b/.test(tag) ? '\n' : ' ';
    i = close + 1;
  }
  return out;
}

function stripTags(html) {
  return dropTags(dropBlocks(String(html || '').slice(0, REFERENCE_HTML_MAX)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d{1,7});/g, (m, n) => { try { return String.fromCodePoint(Number(n)); } catch { return ' '; } })
    .replace(/&#x([0-9a-f]{1,6});/gi, (m, n) => { try { return String.fromCodePoint(parseInt(n, 16)); } catch { return ' '; } })
    .replace(/&ordm;/gi, 'º')
    .replace(/&deg;/gi, '°')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&amp;/gi, '&');
}

/** The body text a mail's references are read from: its text, else its HTML as text, else the preview; first ~2 KB. */
export function referenceBodyHead(email) {
  const text = email?.bodyText && String(email.bodyText).trim()
    ? String(email.bodyText).slice(0, REFERENCE_HTML_MAX)
    : stripTags(email?.bodyHtml || '') || String(email?.bodyPreview || '');
  return text.slice(0, REFERENCE_BODY_HEAD);
}

const KIND_OF_WORD = (word) => {
  const w = String(word || '').toLowerCase().replace(/\s+/g, ' ');
  if (w === 'invoice' || w === 'inv') return 'invoice';
  if (w === 'receipt') return 'receipt';
  return 'order'; // order, purchase order, po, p.o.
};

/** Reference entries in one piece of text: [{ token, kind }], in order of appearance, one per token. */
export function referenceEntriesInText(text) {
  const s = String(text || '').slice(0, REFERENCE_HTML_MAX);
  if (!s) return [];
  const found = [];
  const after = (m) => s.slice(m.index + m[0].length, m.index + m[0].length + 4) || '';
  for (const m of s.matchAll(CODE_RE)) {
    if (!isReferenceId(m[2], after(m))) continue;
    // A code keeps its letters (INV100001); "PO 100007" too (PO100007).
    found.push({ at: m.index, token: normalise(`${m[1].replace(/\./g, '')}${m[2]}`), kind: KIND_OF_WORD(m[1].replace(/\./g, '')) });
  }
  for (const m of s.matchAll(WORD_RE)) {
    if (isReferenceId(m[2], after(m))) found.push({ at: m.index, token: normalise(m[2]), kind: KIND_OF_WORD(m[1]) });
  }
  for (const m of s.matchAll(NUMERO_RE)) {
    if (isReferenceId(m[1], after(m))) found.push({ at: m.index, token: normalise(m[1]), kind: 'invoice' });
  }
  found.sort((a, b) => a.at - b.at);
  const out = [];
  for (const f of found) {
    const same = out.find((o) => o.token === f.token);
    if (!same) out.push({ token: f.token, kind: f.kind });
    else if (f.kind === 'invoice') same.kind = 'invoice'; // "Invoice INV-100001" and "INV-100001": an invoice
  }
  return out.slice(0, MAX_REFERENCES);
}

/** Reference tokens in one piece of text. */
export function referencesInText(text) {
  return referenceEntriesInText(text).map((e) => e.token);
}

/**
 * A mail's references, subject first, then the first ~2 KB of its body:
 * `all` every token, `invoice` the invoice numbers only (INV…, invoice #/no., nº).
 */
export function mailReferenceSet(email) {
  const entries = [];
  for (const e of [...referenceEntriesInText(email?.subject), ...referenceEntriesInText(referenceBodyHead(email))]) {
    const same = entries.find((o) => o.token === e.token);
    if (!same) entries.push({ ...e });
    else if (e.kind === 'invoice') same.kind = 'invoice';
  }
  const kept = entries.slice(0, MAX_REFERENCES);
  return { all: kept.map((e) => e.token), invoice: kept.filter((e) => e.kind === 'invoice').map((e) => e.token) };
}

/** Every reference token in a mail. */
export function mailReferences(email) {
  return mailReferenceSet(email).all;
}

/** References two lists share by digits (the burst guard's loose comparison), as they appear in `a`. */
export function sharedReferences(a, b) {
  const theirs = new Set((Array.isArray(b) ? b : []).map(digitsOf).filter(Boolean));
  return (Array.isArray(a) ? a : []).filter((t) => theirs.has(digitsOf(t)));
}

/**
 * The burst guard's question: does this mail carry a reference none of the
 * burst's earlier mails carried? Returns the first such reference, or null
 * (no reference at all, or every one of them was seen before: a repeat).
 */
export function distinctReference(references, seenBefore) {
  const refs = Array.isArray(references) ? references : [];
  if (!refs.length) return null;
  if (sharedReferences(refs, seenBefore).length) return null;
  return refs[0];
}

const AUTOREPLY_SUBJECT = /^(automatic reply|auto(mated)? (reply|response)|out of office|undeliverable|delivery status notification|mail delivery failed)/i;

/**
 * Mail that never gets the burst guard's distinct-reference pass: it says it is
 * automatic (Auto-Submitted other than "no"; Precedence auto_reply, bulk or
 * junk) or its subject reads like an automatic reply. The caller adds its own
 * helpdesk-acknowledgement check.
 */
export function automaticMailReason(email) {
  const auto = String(email?.autoSubmitted || '').trim().toLowerCase();
  if (auto && auto !== 'no') return 'auto_submitted';
  const precedence = String(email?.precedence || '').trim().toLowerCase();
  if (['auto_reply', 'bulk', 'junk'].includes(precedence)) return 'precedence';
  if (AUTOREPLY_SUBJECT.test(String(email?.subject || '').trim())) return 'autoreply_subject';
  return null;
}

/** Lowercased address, no display name or angle brackets. */
export function normaliseAddress(address) {
  const raw = String(address || '').trim().toLowerCase();
  const inBrackets = raw.match(/<([^<>]+)>/);
  return (inBrackets ? inBrackets[1] : raw).trim();
}

/** Angle-bracketed ids from In-Reply-To and References. */
export function threadingIds(email) {
  const raw = `${email?.inReplyTo || ''} ${email?.references || ''}`.slice(0, 20000);
  return [...new Set([...raw.matchAll(/<[^<>\s]{1,300}>/g)].map((m) => m[0]))];
}

/** The sender's domain passed DMARC (or Microsoft's composite check): 'pass', 'fail' or 'missing'. */
export function senderAuthentication(authenticationResults) {
  const raw = String(authenticationResults || '');
  if (!raw.trim()) return 'missing';
  return /\b(?:dmarc|compauth)\s*=\s*pass\b/i.test(raw) ? 'pass' : 'fail';
}

const ATTACH_CLOSED_DAYS = 30;
const NOT_ATTACHABLE = ['deleted', 'spam', 'merged'];

/**
 * Repeat reminder → one candidate ticket. Every one of these must hold (pure:
 * the caller has read the facts):
 *   - the ticket is in the mail's workspace, not deleted / spam / merged;
 *   - its base status is not Closed or Resolved for more than 30 days (a
 *     ticket closed more recently is added to quietly: `quiet`);
 *   - the sender is not one of our own mailboxes or agents;
 *   - the sender is the ticket's requester, or sent an earlier message on it;
 *   - the mail carries at least one invoice number (an order or PO number
 *     alone never counts) and every one of them is on the ticket, compared as
 *     whole tokens;
 *   - an In-Reply-To / References id of the mail is a message id already on
 *     this ticket.
 *
 * @param {object} f
 * @param {number} f.workspaceId          the mail's workspace
 * @param {object} f.ticket               { id, workspaceId, status }
 * @param {string|null} f.baseStatus      Open | Pending | Resolved | Closed (statusService), or null
 * @param {Date|string|null} f.endedAt    when it was closed or resolved (ticketEndedAt)
 * @param {boolean} [f.merged]            the ticket was merged into another
 * @param {string} f.sender               the mail's From
 * @param {boolean} f.senderIsOurs        one of our mailboxes or an agent
 * @param {string[]} f.ticketSenders      the requester's address and senders of earlier incoming messages
 * @param {string[]} f.mailInvoiceRefs    mailReferenceSet(email).invoice
 * @param {string[]} f.ticketRefs         every reference token on the ticket (subject + description head)
 * @param {string[]} f.threadIds          threadingIds(email)
 * @param {string[]} f.ticketMessageIds   message ids already on the ticket
 * @param {number} [now]
 * @returns {{ attach: boolean, why: string, refs?: string[], evidence?: string, quiet?: boolean }}
 */
export function sameInvoiceThreadVerdict(f, now = Date.now()) {
  const t = f?.ticket;
  if (!t?.id) return { attach: false, why: 'no_ticket' };
  if (Number(t.workspaceId) !== Number(f.workspaceId)) return { attach: false, why: 'other_workspace' };
  if (NOT_ATTACHABLE.includes(String(t.status || '').toLowerCase()) || f.merged) return { attach: false, why: 'ticket_gone' };
  const ended = f.baseStatus ? ['closed', 'resolved'].includes(String(f.baseStatus).toLowerCase()) : /^(closed|resolved)$/i.test(String(t.status || ''));
  if (ended && (!f.endedAt || now - new Date(f.endedAt).getTime() > ATTACH_CLOSED_DAYS * 86400000)) return { attach: false, why: 'closed_long_ago' };
  if (f.senderIsOurs) return { attach: false, why: 'our_own_sender' };
  const sender = normaliseAddress(f.sender);
  if (!sender || !(f.ticketSenders || []).map(normaliseAddress).includes(sender)) return { attach: false, why: 'other_sender' };
  const mine = [...new Set((f.mailInvoiceRefs || []).map(String))];
  if (!mine.length) return { attach: false, why: 'no_invoice_reference' };
  const theirs = new Set((f.ticketRefs || []).map(String));
  if (mine.some((r) => !theirs.has(r))) return { attach: false, why: 'invoice_reference_not_on_ticket' };
  const onTicket = new Set((f.ticketMessageIds || []).map((m) => String(m).trim().toLowerCase()).filter(Boolean));
  if (!(f.threadIds || []).some((id) => onTicket.has(String(id).trim().toLowerCase()))) return { attach: false, why: 'no_threading_evidence' };
  return { attach: true, why: 'same_invoice_same_thread', refs: mine, evidence: 'message_on_ticket', quiet: ended };
}

/** One verdict per candidate ticket → the ticket to add the mail to: only when exactly one passes. */
export function pickSameInvoiceTicket(verdicts) {
  const list = Array.isArray(verdicts) ? verdicts : [];
  const passing = list.filter((v) => v?.verdict?.attach);
  if (passing.length === 1) return { attach: true, ticketId: passing[0].ticketId, verdict: passing[0].verdict };
  if (passing.length > 1) return { attach: false, why: 'several_tickets_pass', ticketIds: passing.map((v) => v.ticketId) };
  const first = list[0]?.verdict;
  return { attach: false, why: first?.why || 'no_candidate' };
}

export default {
  mailReferences, mailReferenceSet, referencesInText, referenceEntriesInText, referenceBodyHead, sharedReferences,
  distinctReference, automaticMailReason, threadingIds, normaliseAddress, senderAuthentication,
  sameInvoiceThreadVerdict, pickSameInvoiceTicket,
};
