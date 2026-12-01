/**
 * Partner team structured hand-off (QA 11-30 #4).
 *
 * A partner team's triage sometimes routes a request TO us as new mail in a
 * fixed shape (no FW: prefix, no forward header block):
 *
 *   Subject: [Handoff] Issue/Incident request from <Name> - <original subject> [#REF-000123]
 *   Hi IT Help Desk, A support request has come in … Key details:
 *     Requester         | Name <person@example.com>
 *     Category detected | Issue/Incident
 *     Reference         | #REF-000123
 *     Original subject  | <original subject>
 *   Please pick this up and reply to the requester directly. …
 *   Original message
 *   <the requester's own text>
 *
 * parsePartnerHandoff reads it from the HTML (table cells) or the text form,
 * tolerant of styling and spacing: labels match case-insensitively, inline
 * styles are never relied on. It is a pure parser — WHO may send it (a partner
 * team) and whether the requester is acceptable are the intake's checks
 * (agentIntakeService.partnerForwardIntake).
 *
 * Recognised only with a Requester row holding a valid address AND either an
 * Original subject row, or the "[Handoff]" subject tag with an Original
 * message block. Returns null otherwise.
 */
import { decodeEntities, htmlToText, parseAddress } from './forwardedMailParser.js';

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
// Each body is cut here before any regex runs (review, 30 Nov): the format is
// a short covering note, a few rows and one message.
export const MAX_PARSE_CHARS = 200 * 1024;
const HANDOFF_TAG = /^\[\s*hand[\s-]?off\s*\]\s*/i;

// Normalised label → field. Order matters for the text form: longer first.
const LABELS = [
  ['original subject', 'originalSubject'],
  ['category detected', 'category'],
  ['detected category', 'category'],
  ['category', 'category'],
  ['requester', 'requester'],
  ['requestor', 'requester'],
  ['reference number', 'reference'],
  ['reference', 'reference'],
  ['ref', 'reference'],
];
const LABEL_FIELD = new Map(LABELS);
const LABEL_ALT = LABELS.map(([l]) => l.replace(/ /g, '\\s+')).join('|');
// "Label: value", "Label | value", "Label<TAB>value", "Label   value" or "Label value".
const TEXT_ROW = new RegExp(`^\\s*(${LABEL_ALT})\\s*(?:[:|\\t]|\\s)\\s*(.+?)\\s*$`, 'i');
const TEXT_LABEL_ONLY = new RegExp(`^\\s*(${LABEL_ALT})\\s*:?\\s*$`, 'i');
const ORIGINAL_MESSAGE_LINE = /^\s*original\s+message\s*:?\s*$/i;

const normLabel = (s) => String(s || '').replace(/[:|]+\s*$/, '').replace(/\s+/g, ' ').trim().toLowerCase();
// A Requester value only counts when it holds an address ("Requester details
// below" in a covering sentence is not the row).
const acceptable = (field, value) => Boolean(value) && (field !== 'requester' || Boolean(parseAddress(value).email));

/** A raw `<person@example.com>` in HTML is text, not a tag — protect it before tags are stripped. */
function protectBareAddresses(html) {
  return String(html || '').replace(/<\s*([^\s<>@"'=/]+@[^\s<>"'=/]+\.[^\s<>"'=/]+)\s*>/g, '&lt;$1&gt;');
}

function cellText(html) {
  return htmlToText(protectBareAddresses(html)).replace(/\s+/g, ' ').trim();
}

/** Key/value rows from the HTML tables: first cell = label, the rest = value. */
function rowsFromHtml(html) {
  const out = {};
  if (!html) return out;
  for (const row of String(html).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)) {
    const cells = [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]\s*>/gi)].map((m) => cellText(m[1]));
    if (cells.length < 2) continue;
    const field = LABEL_FIELD.get(normLabel(cells[0]));
    const value = cells.slice(1).join(' ').trim();
    if (field && acceptable(field, value) && out[field] === undefined) out[field] = value;
  }
  return out;
}

/** Key/value rows from the text form, read only above the Original message block. */
function rowsFromText(text) {
  const out = {};
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (ORIGINAL_MESSAGE_LINE.test(line)) break;
    const labelOnly = line.match(TEXT_LABEL_ONLY);
    if (labelOnly) {
      // Table cells flattened onto separate lines: the value is the next non-empty line.
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j += 1;
      const field = LABEL_FIELD.get(normLabel(labelOnly[1]));
      const value = j < lines.length && !TEXT_LABEL_ONLY.test(lines[j]) && !ORIGINAL_MESSAGE_LINE.test(lines[j]) ? lines[j].trim() : '';
      if (field && acceptable(field, value) && out[field] === undefined) { out[field] = value; i = j; }
      continue;
    }
    const m = line.match(TEXT_ROW);
    if (!m) continue;
    const field = LABEL_FIELD.get(normLabel(m[1]));
    const value = m[2].replace(/^[:|\s]+/, '').trim();
    if (field && acceptable(field, value) && out[field] === undefined) out[field] = value;
  }
  return out;
}

/**
 * The HTML after the "Original message" label, up to the end of the element
 * that holds both (div depth counting), or null when there is no such label.
 */
function originalBlockHtml(html) {
  if (!html) return null;
  const s = String(html);
  const label = /<(div|p|span|strong|b|h[1-6]|td)\b[^>]*>\s*(?:<[^/][^>]*>\s*)*original\s+message\s*:?\s*(?:<\/[^>]+>\s*)*/i.exec(s);
  if (!label) return null;
  const start = label.index + label[0].length;
  const tagRe = /<(\/?)div\b[^>]*>/gi;
  tagRe.lastIndex = start;
  let depth = 0;
  let end = s.length;
  let m;
  while ((m = tagRe.exec(s))) {
    if (m[1]) {
      if (depth === 0) { end = m.index; break; }
      depth -= 1;
    } else {
      depth += 1;
    }
  }
  const block = s.slice(start, end).trim();
  return block || null;
}

/** The text after the "Original message" line, or null. */
function originalBlockText(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const at = lines.findIndex((l) => ORIGINAL_MESSAGE_LINE.test(l));
  if (at < 0) return null;
  const rest = lines.slice(at + 1).join('\n').trim();
  return rest || null;
}

/**
 * "[Handoff] Issue/Incident request from Alex Example - Laptop problems [#REF-1]"
 * → "Laptop problems". The mail subject unchanged when it is not that shape.
 */
export function handoffSubjectFallback(subject) {
  let s = String(subject || '').replace(/\s+/g, ' ').trim();
  if (!HANDOFF_TAG.test(s)) return s;
  s = s.replace(HANDOFF_TAG, '');
  s = s.replace(/^.*?\brequest\s+from\s+.*?\s+[-–—]\s+/i, '');
  s = s.replace(/\s*\[\s*#?[^\]]{1,40}\]\s*$/, '');
  return s.trim();
}

/** The words the partner wrote above the key-details rows (for the acknowledgement check). */
function introOf(flatText) {
  const lines = String(flatText || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  for (const line of lines) {
    if (ORIGINAL_MESSAGE_LINE.test(line) || TEXT_LABEL_ONLY.test(line)) break;
    const m = line.match(TEXT_ROW);
    if (m && acceptable(LABEL_FIELD.get(normLabel(m[1])), m[2])) break;
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Parse a partner hand-off mail. `{ html, text, subject }` (either body).
 * Recognised only with a Requester row holding an address AND either an
 * Original subject row, or the "[Handoff]" subject tag together with the
 * Original message block (review, 30 Nov: the tag or both rows). Each body
 * is cut at MAX_PARSE_CHARS first, so a huge mail cannot make the scans
 * expensive. Returns null, or {
 *   requester: { email, name }, category, reference, originalSubject,
 *   subject (original subject, else the cleaned mail subject),
 *   originalHtml, originalText (the Original message block, null without one),
 *   hasOriginalBlock, tagged, introText (the partner's words above the rows),
 *   source: 'html' | 'text'
 * }.
 */
export function parsePartnerHandoff({ html: rawHtml = null, text: rawText = null, subject = '' } = {}) {
  const html = rawHtml ? String(rawHtml).slice(0, MAX_PARSE_CHARS) : null;
  const text = rawText ? String(rawText).slice(0, MAX_PARSE_CHARS) : null;
  const tagged = HANDOFF_TAG.test(String(subject || '').trim());
  const htmlRows = rowsFromHtml(html);
  const flat = html ? htmlToText(protectBareAddresses(html)) : '';
  const textRows = rowsFromText(text || flat);
  const flatRows = text && html ? rowsFromText(flat) : {};
  const pick = (field) => htmlRows[field] ?? textRows[field] ?? flatRows[field] ?? null;

  const requesterRaw = pick('requester');
  if (!requesterRaw) return null;
  const requester = parseAddress(decodeEntities(requesterRaw));
  const email = String(requester.email || '').trim().toLowerCase();
  if (!email || !EMAIL_RE.test(email)) return null;

  const originalSubject = pick('originalSubject');
  let originalHtml = originalBlockHtml(html);
  let originalText = originalHtml ? (htmlToText(originalHtml).trim() || null) : null;
  if (!originalText) {
    // No (or an empty) HTML block: the text form's block, without HTML.
    originalHtml = null;
    originalText = originalBlockText(text) || originalBlockText(flat);
  }
  const hasOriginalBlock = Boolean(originalHtml || originalText);
  if (!originalSubject && !(tagged && hasOriginalBlock)) return null;

  const clean = (v) => (v ? String(v).replace(/\s+/g, ' ').trim() || null : null);
  return {
    requester: { email, name: requester.name && requester.name.toLowerCase() !== email ? requester.name : null },
    category: clean(pick('category')),
    reference: clean(pick('reference')),
    originalSubject: clean(originalSubject),
    subject: clean(originalSubject) || handoffSubjectFallback(subject) || null,
    originalHtml: originalHtml || null,
    originalText: originalText || null,
    hasOriginalBlock,
    tagged,
    introText: introOf(text || flat),
    source: Object.keys(htmlRows).length ? 'html' : 'text',
  };
}

export default { parsePartnerHandoff, handoffSubjectFallback };
