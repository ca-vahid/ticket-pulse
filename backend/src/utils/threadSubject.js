/**
 * The words a mail conversation is about, for matching held mail to tickets
 * (mail thread gaps, Dec 2026).
 *
 * A vendor's mail system rewrote "Re: Incident follow-up" into
 * "Re: [ext] ***    Re: Incident follow-up": the tag and the stray asterisks
 * sat between two reply prefixes, so the older normaliser (which strips one
 * run of prefixes at the start) never reached the subject itself. This one
 * peels, again and again until nothing changes:
 *   - reply / forward prefixes in the usual languages (Re:, RE[2]:, Fwd:, AW:, SV:, ...)
 *   - external-sender tags mail gateways add ([ext], [EXT], [External],
 *     [External Email], (External), EXTERNAL:, Caution: ..., *** ...)
 *   - our own ticket tokens ([TP-123], TP-123, [#12345])
 * and returns the rest in lowercase with single spaces. Pure; never throws.
 */

const REPLY_PREFIX = /^(?:re|fw|fwd|aw|wg|tr|rv|sv|vs|enc|antw|odp|vb|ynt|r)\s*(?:\[\d+\]|\(\d+\))?\s*[:：]\s*/i;
// Tags mail gateways put in front of mail from outside the company.
const EXTERNAL_WORDS = '(?:ext|extern|externe|external|external\\s+(?:email|e-mail|mail|message|sender)|eext|outside(?:\\s+email)?|caution|warning|suspicious|spam|phish(?:ing)?|secure|encrypt(?:ed)?|confidential|not\\s+verified|unverified)';
const BRACKET_TAG = new RegExp(`^[\\[(<{]\\s*${EXTERNAL_WORDS}\\s*[\\])>}]\\s*[:\\-–]?\\s*`, 'i');
// Unbracketed, only the outside-mail words ("EXTERNAL:", "Ext -"): "Warning:", "Secure:" or
// "Confidential:" at the start of a subject are real words and stay (review, 12 Dec 2026).
const WORD_TAG = /^(?:ext|external(?:\s+(?:email|e-mail|mail|message|sender))?)\s*[:\-–]\s*/i;
// "Caution: External email - ", "CAUTION - EXTERNAL SENDER:"
const CAUTION_EXTERNAL = /^(?:caution|warning|notice)\s*[:\-–]?\s*external(?:\s+(?:email|e-mail|mail|message|sender))?\s*[:\-–]?\s*/i;
const STARS = /^[*!#~=_\-–]{2,}\s*/;
const LEADING_PUNCT = /^[\s:;,.\-–|]+/;
const TICKET_TOKENS = [
  /\[\s*TP-\d+\s*\]/gi,
  /\bTP-\d{3,}\b/gi,
  /\[\s*#?\s*(?:INC|SR|CASE)?-?\d{4,}\s*\]/gi,
];

export function normalizeThreadSubject(subject) {
  let s = String(subject ?? '');
  for (const re of TICKET_TOKENS) s = s.replace(re, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 25; i += 1) {
    const before = s;
    s = s.replace(REPLY_PREFIX, '')
      .replace(CAUTION_EXTERNAL, '')
      .replace(BRACKET_TAG, '')
      .replace(WORD_TAG, '')
      .replace(STARS, '')
      .replace(LEADING_PUNCT, '')
      .trim();
    if (s === before) break;
  }
  return s.replace(/[\s*]+$/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Long enough to mean something: "hi", "test", "re:" never make a candidate. */
export function isDistinctiveSubject(normalized) {
  const s = String(normalized || '');
  return s.length >= 8 && /[a-z]/i.test(s) && s.split(' ').length >= 2;
}

export default { normalizeThreadSubject, isDistinctiveSubject };
