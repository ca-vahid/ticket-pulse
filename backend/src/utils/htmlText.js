/**
 * The one HTML → plain-text converter and entity decoder (Dec 2026).
 *
 * Ticket text showed codes like `&quot;` because a dozen separate helpers each
 * stripped tags but decoded only some entities (often just &nbsp; &amp; &lt;
 * &gt;), some decoded before stripping, and a few decoded twice. Everything that
 * STORES or sends plain text (tickets.description_text, thread body_text,
 * snippets, Teams / AI / e-mail plain parts) decodes through here.
 *
 * Rules:
 *  - Entities are decoded exactly ONCE, in one pass: `&amp;quot;` becomes the
 *    text `&quot;`, never `"`.
 *  - Decoding happens AFTER tags are stripped, so an escaped `&lt;script&gt;`
 *    in a mail survives as the visible text `<script>`. Whoever puts plain text
 *    back into HTML escapes it (escapeHtml in htmlContent.js); React text nodes
 *    are safe as they are.
 *  - Unknown names (`&zzz;`) and invalid numbers are left as written.
 *  - A no-break space (`&nbsp;`, `&#160;`, U+00A0) becomes an ordinary space.
 *
 * Keep in sync with the frontend copy: frontend/src/utils/decodeEntities.js
 */
// htmlContent.js imports decodeEntities from here; the cycle is safe because
// neither module calls the other's functions while it loads.
import { looksLikeRealHtml } from './htmlContent.js';

// The named entities that turn up in mail and pasted Office / web text.
// Case matters for the accented letters (&Eacute; vs &eacute;); the four
// ASCII ones also have the upper-case legacy spellings browsers accept.
const NAMED = Object.freeze({
  quot: '"', QUOT: '"', amp: '&', AMP: '&', lt: '<', LT: '<', gt: '>', GT: '>',
  apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', zwnj: '\u200c', zwj: '\u200d',
  shy: '\u00ad', ndash: '–', mdash: '—', minus: '−', hyphen: '‐', dash: '‐',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
  laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›', prime: '′', Prime: '″',
  hellip: '…', bull: '•', middot: '·', sdot: '⋅', dagger: '†', Dagger: '‡',
  copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', times: '×',
  divide: '÷', frac12: '½', frac14: '¼', frac34: '¾', sup1: '¹', sup2: '²', sup3: '³',
  micro: 'µ', para: '¶', sect: '§', cent: '¢', pound: '£', euro: '€', yen: '¥',
  curren: '¤', iexcl: '¡', iquest: '¿', brvbar: '¦', uml: '¨', ordf: 'ª', ordm: 'º',
  not: '¬', macr: '¯', acute: '´', cedil: '¸', permil: '‰', larr: '←', rarr: '→',
  uarr: '↑', darr: '↓', harr: '↔', lArr: '⇐', rArr: '⇒', hArr: '⇔', check: '✓',
  le: '≤', ge: '≥', ne: '≠', asymp: '≈', infin: '∞', hearts: '♥', star: '☆',
  Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä', Aring: 'Å', AElig: 'Æ',
  Ccedil: 'Ç', Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë', Igrave: 'Ì', Iacute: 'Í',
  Icirc: 'Î', Iuml: 'Ï', ETH: 'Ð', Ntilde: 'Ñ', Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô',
  Otilde: 'Õ', Ouml: 'Ö', Oslash: 'Ø', Ugrave: 'Ù', Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü',
  Yacute: 'Ý', THORN: 'Þ', szlig: 'ß', agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã',
  auml: 'ä', aring: 'å', aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê',
  euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', eth: 'ð', ntilde: 'ñ',
  ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø', ugrave: 'ù',
  uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', thorn: 'þ', yuml: 'ÿ', Yuml: 'Ÿ',
  OElig: 'Œ', oelig: 'œ', Scaron: 'Š', scaron: 'š', Zcaron: 'Ž', zcaron: 'ž', fnof: 'ƒ',
  circ: 'ˆ', tilde: '˜', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', pi: 'π',
  sigma: 'σ', mu: 'μ', Omega: 'Ω', omega: 'ω',
});

// Numeric references 128–159 name Windows-1252 characters in mail written by
// old Outlook / Word (&#146; is a right quote), as the HTML standard reads them.
const CP1252 = Object.freeze({
  128: '€', 130: '‚', 131: 'ƒ', 132: '„', 133: '…', 134: '†', 135: '‡',
  136: 'ˆ', 137: '‰', 138: 'Š', 139: '‹', 140: 'Œ', 142: 'Ž', 145: '‘',
  146: '’', 147: '“', 148: '”', 149: '•', 150: '–', 151: '—', 152: '˜',
  153: '™', 154: 'š', 155: '›', 156: 'œ', 158: 'ž', 159: 'Ÿ',
});

/** Matches one entity reference (with its semicolon). Exported for the backfill. */
export const ENTITY_RE = /&(?:#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/;
const ENTITY_RE_G = /&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g;

function fromCodePoint(cp, whole) {
  if (!Number.isFinite(cp)) return whole;
  if (cp === 160) return ' ';
  if (CP1252[cp]) return CP1252[cp];
  // NUL, C0 controls other than tab/newline/CR, surrogates and out-of-range
  // numbers are left as written rather than invented.
  if (cp < 9 || (cp > 13 && cp < 32) || cp === 11 || cp === 12 || (cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff) return whole;
  try { return String.fromCodePoint(cp); } catch { return whole; }
}

/**
 * Decode every named and numeric entity in already-plain text, exactly once.
 * null/undefined come back as they are; anything else is stringified.
 */
export function decodeEntities(text) {
  if (text === null || text === undefined) return text;
  const s = String(text);
  if (!s.includes('&')) return s;
  return s.replace(ENTITY_RE_G, (whole, code) => {
    if (code[0] === '#') {
      const hex = code[1] === 'x' || code[1] === 'X';
      return fromCodePoint(parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10), whole);
    }
    return Object.prototype.hasOwnProperty.call(NAMED, code) ? NAMED[code] : whole;
  });
}

/** True when the text carries at least one entity reference. */
export function hasEntities(text) {
  return typeof text === 'string' && text.includes('&') && ENTITY_RE.test(text);
}

/**
 * HTML → plain text lines, the way a mail client reads it: comments and
 * script/style/head/title dropped, block closers and <br> become newlines,
 * table cells a space, the remaining tags removed, entities decoded once,
 * whitespace collapsed per line and runs of blank lines limited to one.
 * Returns '' for empty input. `{ trim: false }` keeps the leading / trailing
 * line breaks (the forwarded-mail parser reads line positions).
 */
export function htmlToPlainText(html, { trim = true } = {}) {
  if (html === null || html === undefined || html === '') return '';
  let s = String(html);
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  // A <br> followed by a source newline is ONE line break, not two.
  s = s.replace(/<br\s*\/?>[ \t]*\r?\n?/gi, '\n');
  s = s.replace(/<\/(p|div|tr|li|h[1-6]|blockquote|table|pre|section|article|header|footer)\s*>/gi, '\n');
  s = s.replace(/<(p|div|tr|li|h[1-6]|blockquote|table|pre|hr)\b[^>]*>/gi, '\n');
  s = s.replace(/<td\b[^>]*>/gi, ' ');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  s = s.replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n');
  const text = s.split('\n').map((l) => l.replace(/[ \t\f\v]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n');
  return trim ? text.trim() : text;
}

// The strict trigger (4.4.81 review): with no HTML companion to compare with, a
// stored "plain" value counts as markup only when it starts with a formatting
// tag, has a closing block tag, or has two or more FORMATTING opening tags. Tags
// mentioned in passing ("use <b> for bold", "shows <br> tags", "Set List<Option>
// and Optional<Time>", "<Input> and <Select>", "<code>x</code> and <kbd>y</kbd>",
// "<Button onClick>", a log line's "<title>Error</title>") stay text. Accepted:
// "Hi <b>Bob</b>, see <i>this</i>" and "Use <p> and </p> tags" still convert —
// rare, and they read as markup.
const FORMATTING_TAGS = 'p|div|br|b|strong|i|em|u|a|ul|ol|li|span|table|tr|td|th|h[1-6]|blockquote|pre|hr|img';
const MARKUP_START_RE = new RegExp(`^\\s*<(?:html|body|font|tbody|section|article|${FORMATTING_TAGS})(?=[\\s/>])[^>]*>`, 'i');
const FORMATTING_OPENING_TAG_RE_G = new RegExp(`<(?:${FORMATTING_TAGS})(?=[\\s/>])[^>]*>`, 'gi');
const CLOSING_BLOCK_RE = /<\/(?:p|div|li|td|tr)\s*>/i;

/** The strict trigger above, for a value that has no HTML companion. */
export function looksLikeStoredMarkup(value) {
  const s = String(value ?? '');
  if (!looksLikeRealHtml(s)) return false;
  return MARKUP_START_RE.test(s) || CLOSING_BLOCK_RE.test(s)
    || (s.match(FORMATTING_OPENING_TAG_RE_G) || []).length >= 2;
}

const squash = (s) => String(s).replace(/\s+/g, ' ').trim();

/**
 * True when `text` is the same markup as its HTML companion: identical, or the
 * same plain text once both are converted. "use <b> for bold" next to
 * "<p>use &lt;b&gt; for bold</p>" is NOT (the HTML says the brackets are text).
 */
export function sameMarkup(text, html) {
  if (typeof text !== 'string' || typeof html !== 'string' || !html.trim()) return false;
  if (text.trim() === html.trim()) return true;
  return squash(htmlToPlainText(text)) === squash(htmlToPlainText(html));
}

/**
 * Whether a stored plain-text value really is markup. With an HTML companion
 * (a thread entry's body_html, a ticket's description) it must be the same
 * markup as the companion; without one it must pass the strict trigger.
 */
export function storedTextIsMarkup(value, companion = null) {
  if (typeof value !== 'string' || !looksLikeRealHtml(value)) return false;
  const hasCompanion = typeof companion === 'string' && companion.trim() !== '';
  return hasCompanion ? sameMarkup(value, companion) : looksLikeStoredMarkup(value);
}

/**
 * A stored plain-text value on its way OUT (API v1, webhooks, Teams; 4.4.81).
 * A few stored "plain" values hold real HTML tags: FreshService's own
 * description_text carries markup, and notes written before 4.4.81 could keep
 * the HTML sent in both fields. Such a value (storedTextIsMarkup, checked
 * against `companion` when there is one) goes out as htmlToPlainText of it;
 * anything else, including text that mentions a tag, "a < b" or an
 * "[Image: name]" marker, goes out exactly as stored. null/undefined come back
 * as they are.
 */
export function plainTextOut(value, companion = null) {
  if (value === null || value === undefined) return value;
  const s = String(value);
  return storedTextIsMarkup(s, companion) ? htmlToPlainText(s) : s;
}

/**
 * The ticket-description flavour, which tickets.description_text and agent
 * thread body_text have always been stored in: style/script dropped, a <br>
 * with text after it and a closing p/div/li/h* become a newline, every other
 * tag a space, entities decoded once, spaces collapsed (newlines kept, at most
 * one blank line). Returns '' for empty input. Used by ticketService and
 * descriptionRevisions so both store and compare the same text.
 */
export function htmlToDescriptionText(html) {
  if (!html) return '';
  return decodeEntities(String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>(?=.)/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]*>/g, ' '))
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
