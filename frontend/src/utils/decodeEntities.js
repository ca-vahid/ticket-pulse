/**
 * HTML entities → characters for text the app shows as TEXT (Dec 2026).
 *
 * Stored plain text is decoded on write by the backend (backend/src/utils/
 * htmlText.js, keep the two in sync) and older rows by the backfill script, so
 * display code does NOT decode it again (that would decode twice). This is used
 * where text is known to carry codes: approval notes (noteText.cleanNoteText).
 *
 * Pure (no DOM, works in tests). Decodes every named and numeric entity
 * exactly ONCE: "&amp;quot;" reads "&quot;", never '"'. Unknown names and
 * invalid numbers are left as written; a no-break space becomes a space.
 * The result is text: render it as a React text node, never as HTML.
 */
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

// Numeric references 128–159 are Windows-1252 characters in old Outlook / Word mail.
const CP1252 = Object.freeze({
  128: '€', 130: '‚', 131: 'ƒ', 132: '„', 133: '…', 134: '†', 135: '‡',
  136: 'ˆ', 137: '‰', 138: 'Š', 139: '‹', 140: 'Œ', 142: 'Ž', 145: '‘',
  146: '’', 147: '“', 148: '”', 149: '•', 150: '–', 151: '—', 152: '˜',
  153: '™', 154: 'š', 155: '›', 156: 'œ', 158: 'ž', 159: 'Ÿ',
});

const ENTITY_RE_G = /&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g;

function fromCodePoint(cp, whole) {
  if (!Number.isFinite(cp)) return whole;
  if (cp === 160) return ' ';
  if (CP1252[cp]) return CP1252[cp];
  if (cp < 9 || (cp > 13 && cp < 32) || cp === 11 || cp === 12 || (cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff) return whole;
  try { return String.fromCodePoint(cp); } catch { return whole; }
}

/** Every entity decoded once. null/undefined come back as they are. */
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

export default decodeEntities;
