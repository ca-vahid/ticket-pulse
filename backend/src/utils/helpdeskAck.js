/**
 * Is this mail another help desk's automatic acknowledgement ("We have
 * received your request. Your ticket number is SOL-4411")? DS hand-over
 * follow-ups (Nov 2026): a partner team's reply on a ticket handed over to it
 * is filed as a note, and a person's reply also e-mails the agent who handed
 * it over. The partner system's own receipts must not; nor may such a receipt
 * be read as the team forwarding a new request.
 *
 * A heuristic, kept in one place so it is easy to tune, and narrow on purpose:
 * when unsure, it says "not an acknowledgement" (the notice goes; a person
 * reading one receipt costs less than missing a hand-back).
 *   - The subject is judged without its RE:/FW: chain, our [TP-n] token and
 *     the ticket's own subject ("RE: FW: Parcel not received [TP-3101]" says
 *     nothing about the mail itself).
 *   - The subject, or the first line of what they wrote, must use help-desk
 *     phrasing (ACK_PATTERN), AND the written text must be short (under
 *     ACK_MAX_CHARS). A long mail is a person explaining something.
 * Headers (Auto-Submitted, Precedence, no-reply senders, auto-reply subjects)
 * are the loop check's job (utils/loopMail.js), not this one's.
 */
export const ACK_PATTERN = new RegExp([
  '\\b(?:request|ticket|message|case)\\s+(?:has\\s+been\\s+|was\\s+)?(?:received|logged|created|opened)\\b',
  '\\bwe(?:[\'\u2019]ve|\\s+have)\\s+received\\s+your\\b',
  '\\bthank\\s+you\\s+for\\s+contacting\\b',
  '\\byour\\s+(?:request|ticket)\\s+(?:number|#|id)\\s+is\\b',
].join('|'), 'i');
export const ACK_MAX_CHARS = 600;

const PREFIX_CHAIN = /^(?:\s*(?:\[[^\]]{1,40}\]\s*)?(?:re|aw|sv|antw|antwort|fw|fwd|wg|tr|rv|enc|vs|vb|r|odp|ynt)\s*:\s*)+/i;
const TP_TOKEN = /\[\s*TP-\d+\s*\]/gi;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The subject with the RE:/FW: chain, [TP-n] tokens and the ticket's own subject taken out. */
export function ackSubjectWords(subject, ticketSubject = null) {
  let s = String(subject || '').replace(/[\r\n]+/g, ' ');
  s = s.replace(TP_TOKEN, ' ').replace(PREFIX_CHAIN, '');
  const own = String(ticketSubject || '').replace(TP_TOKEN, ' ').replace(PREFIX_CHAIN, '').replace(/\s+/g, ' ').trim();
  if (own) s = s.replace(new RegExp(escapeRe(own).replace(/ /g, '\\s+'), 'gi'), ' ');
  return s.replace(/\s+/g, ' ').trim();
}

/** The first non-blank line of a text. */
function firstLine(text) {
  return String(text || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
}

/**
 * @param {{ subject?: string|null, text?: string|null, ticketSubject?: string|null }} mail
 *   `text` is what the sender wrote (quoted history already stripped), as plain
 *   text; `ticketSubject` the subject of the ticket it is about, when known.
 * @returns {boolean}
 */
export function looksLikeHelpdeskAck({ subject = '', text = '', ticketSubject = null } = {}) {
  const body = String(text || '').replace(/\s+/g, ' ').trim();
  if (body.length >= ACK_MAX_CHARS) return false;
  return ACK_PATTERN.test(ackSubjectWords(subject, ticketSubject)) || ACK_PATTERN.test(firstLine(text));
}

export default { looksLikeHelpdeskAck, ackSubjectWords, ACK_PATTERN, ACK_MAX_CHARS };
