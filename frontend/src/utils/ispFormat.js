/**
 * Emergency ISP information (QA 12-15 item 3) — pure helpers for the On-call
 * page's ISP tab: the quick look read out of a site's "Outage Quick Look"
 * section, phone numbers as tel: links, links in verbatim values, search.
 *
 * The secret rule mirrors backend/src/services/ispInfo/ispSecrets.js (the
 * server is the authority: it strips and refuses; the editor only uses this
 * to offer a vault-name box instead of a value box). Keep the two in step.
 */

const KEY_WORDS = 'api|access|private|secret|license|licence|product|activation|recovery|encryption|ssh|wep|wpa2?|wpa3|wi-?fi|wireless|network|vpn|ike|tunnel|auth(?:entication)?|shared|security';
const CODE_WORDS = 'security|verification|alarm|door|gate|access|unlock|entry|keypad|disarm|lockbox|lock\\s*box|padlock|safe|lock';
const CODE_SUFFIX = '(?:codes?|answers?|combinations?|combos?)';
const SECRET_NAME_PATTERNS = [
  /\bpass(?:word|code|phrase|wd|wrd)s?\b/i,
  /\bpass\s+phrases?\b/i,
  /\b(?:pw|pwd|pass)\b/i,
  /\bpins?\b/i,
  /\bnip\b/i,
  /\bpuk\d?\b/i,
  /\bpsks?\b/i,
  /\bpre-?shared\b/i,
  /\bsecrets?\b/i,
  /\btokens?\b/i,
  /\bcredentials?\b/i,
  /\bcreds\b/i,
  /\bcommunity\s*strings?\b/i,
  /\bsnmp\s+community\b/i,
  /\bmot\s+de\s+passe\b/i,
  /\bcl[ée]s?(?![a-z])/i,
  new RegExp(`\\b(?:${CODE_WORDS})[\\s_-]*${CODE_SUFFIX}\\b`, 'i'),
  new RegExp(`\\b(?:${KEY_WORDS})[\\s_-]*keys?\\b`, 'i'),
];
// Taken out before testing, so "Key holder PIN" is still a secret.
const NOT_SECRET_PHRASES = [
  /\bkey\s*holders?\b/gi, /\bno secrets\b/gi, /\bpass[\s-]?through\b/gi, /\bby-?pass(?:es|ed|ing)?\b/gi,
  /\bpin[\s-]?outs?\b/gi, /\bpins?\s+\d{1,2}\b/gi, /\bpin\s*(?:assignments?|layouts?|headers?|counts?)\b/gi,
  /\b(?:hall|parking|boarding|visitor|bus|transit|day|season)\s+pass(?:es)?\b/gi, /\btoken[\s-]?rings?\b/gi,
];

export function isSecretName(name) {
  let text = String(name || '').replace(/\*+/g, ' ');
  for (const re of NOT_SECRET_PHRASES) text = text.replace(re, ' ');
  text = text.trim();
  if (!text) return false;
  return SECRET_NAME_PATTERNS.some((re) => re.test(text));
}

/** Is a table cell a vault reference ("🔐 Vault: …") rather than a value? */
export const isVaultReference = (cell) => /^\W*vault\s*:/iu.test(String(cell ?? '').trim());

/**
 * Is cell k of a table row secret? Every cell of a column named like a
 * credential, and the value cell (the second) of a row whose first cell is
 * named like one — unless that cell only names a vault entry.
 */
export function isSecretCell(columns, row, k) {
  if (isSecretName(columns?.[k])) return true;
  return k === 1 && isSecretName(row?.[0]) && !isVaultReference(row?.[k]);
}

const KEYPAD = { a: 2, b: 2, c: 2, d: 3, e: 3, f: 3, g: 4, h: 4, i: 4, j: 5, k: 5, l: 5, m: 6, n: 6, o: 6, p: 7, q: 7, r: 7, s: 7, t: 8, u: 8, v: 8, w: 9, x: 9, y: 9, z: 9 };

/** A dialable tel: href for a written number ("1 866 310-BELL" → tel:+18663102355), or null. */
export function telHref(written) {
  const raw = String(written || '').trim();
  if (!raw) return null;
  const plus = raw.startsWith('+');
  const digits = raw.replace(/[a-z]/gi, (ch) => String(KEYPAD[ch.toLowerCase()] ?? '')).replace(/\D/g, '');
  if (digits.length < 7) return null;
  if (plus) return `tel:+${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `tel:+${digits}`;
  if (digits.length === 10) return `tel:+1${digits}`;
  return `tel:${digits}`;
}

// North American numbers, vanity letters allowed after the area code; or an explicit + international number.
const NANP_RE = /(?<![\w./@-])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?[\dA-Za-z]{3}[\s.-]?[\dA-Za-z]{4}(?![\w@-])/g;
const INTL_RE = /(?<![\w./@-])\+\d[\d\s().-]{6,}\d(?![\w@-])/g;

/** Phone numbers written in a text, in order: [{ text, index }]. */
export function findPhones(text) {
  const s = String(text || '');
  const found = [];
  for (const re of [NANP_RE, INTL_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) {
      const t = m[0].trim();
      // Ten digits, or a toll-free vanity number ("1-800-FLOWERS"); "604 Example" is a word, not a number.
      const digitCount = t.replace(/\D/g, '').length;
      const tollFreeVanity = /^(?:\+?1[\s.-]?)?\(?8(?:00|33|44|55|66|77|88)\)?/.test(t);
      if (re === NANP_RE && digitCount < 10 && !tollFreeVanity) continue;
      if (!found.some((f) => m.index < f.index + f.text.length && f.index < m.index + t.length)) found.push({ text: t, index: m.index });
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

const LINK_RE = /\[([^\]]+)\]\(((?:https?:|mailto:|tel:)[^)\s]+)\)|(https?:\/\/[^\s<>()|]+[^\s<>()|.,;:!?'"])|([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

/**
 * A verbatim value as segments for rendering: text, links (markdown links,
 * bare URLs, e-mail addresses) and — when `phones` — tel: links.
 * @returns {{ type: 'text'|'link'|'tel', text: string, href?: string }[]}
 */
export function valueSegments(value, { phones = false } = {}) {
  const s = String(value ?? '');
  const out = [];
  const pushText = (t) => {
    if (!t) return;
    if (!phones) { out.push({ type: 'text', text: t }); return; }
    let last = 0;
    for (const p of findPhones(t)) {
      const href = telHref(p.text);
      if (!href) continue;
      if (p.index > last) out.push({ type: 'text', text: t.slice(last, p.index) });
      out.push({ type: 'tel', text: p.text, href });
      last = p.index + p.text.length;
    }
    if (last < t.length) out.push({ type: 'text', text: t.slice(last) });
  };
  let last = 0;
  LINK_RE.lastIndex = 0;
  let m;
  while ((m = LINK_RE.exec(s))) {
    pushText(s.slice(last, m.index));
    if (m[1]) {
      const href = m[2];
      out.push(href.startsWith('tel:') ? { type: 'tel', text: m[1], href: telHref(href.slice(4)) || href } : { type: 'link', text: m[1], href });
    } else if (m[3]) out.push({ type: 'link', text: m[3], href: m[3] });
    else out.push({ type: 'link', text: m[4], href: `mailto:${m[4]}` });
    last = m.index + m[0].length;
  }
  pushText(s.slice(last));
  return out;
}

/** Fields whose values carry phone numbers worth a tap. */
export const PHONE_FIELD_RE = /(phone|support|contact|staff|landlord|concierge|building|call|helpdesk|noc)/i;

const fieldsOf = (section) => (section?.blocks || []).filter((b) => b.type === 'fields').flatMap((b) => b.fields || []);

/** "Northwind Fibre + NWF-0001" → { provider, circuit }. */
export function splitProvider(value) {
  const s = String(value || '').trim();
  if (!s) return { provider: '', circuit: '' };
  const i = s.indexOf('+');
  if (i < 0) return { provider: s, circuit: '' };
  return { provider: s.slice(0, i).trim(), circuit: s.slice(i + 1).trim() };
}

/** The parts of a support line: first phone, first portal URL (not the vault's), vault entry name. */
export function parseSupport(value) {
  const s = String(value || '');
  const vaultMatch = s.match(/vault:\s*(.+?)(?:\s+[—–]\s+|\s+·\s+|\s*\|\s*|$)/i);
  let vault = vaultMatch ? vaultMatch[1].trim().replace(/[.;,]+$/, '') : null;
  if (vault && (/^</.test(vault) || /^never\b/i.test(vault))) vault = null;
  const beforeVault = vaultMatch ? s.slice(0, vaultMatch.index) : s;
  const urls = valueSegments(beforeVault).filter((x) => x.type === 'link' && /^https?:/i.test(x.href));
  const phones = findPhones(beforeVault);
  const phone = phones.length ? phones[0].text : null;
  return {
    phone,
    phoneHref: phone ? telHref(phone) : null,
    portal: urls.length ? urls[0].href : null,
    vault,
    vaultMentioned: Boolean(vaultMatch),
  };
}

const QUICK_KEYS = [
  ['primaryProvider', /^primary isp\b(?!.*support)/i],
  ['primarySupport', /^primary isp support/i],
  ['secondaryProvider', /^secondary isp\b(?!.*support)/i],
  ['secondarySupport', /^secondary isp support/i],
  ['sdwan', /sd-?wan|failover internet/i],
  ['sts', /\bsts\b/i],
  ['knownIssues', /known issues|flakiness/i],
  ['demarc', /demarc/i],
];

/**
 * The quick look of a site, read from its "Outage Quick Look" section (so an
 * edit there shows here at once). `extra` holds that section's other fields.
 */
export function quickLook(site) {
  const sections = site?.sections || [];
  const section = sections.find((s) => s.kind === 'quicklook') || null;
  const ispSections = sections.filter((s) => s.kind === 'isp');
  const values = {};
  const extra = [];
  for (const f of fieldsOf(section)) {
    const hit = QUICK_KEYS.find(([name, re]) => !(name in values) && re.test(f.key || ''));
    if (hit && !f.redacted) values[hit[0]] = f.value || '';
    else extra.push(f);
  }
  const provider = (which, index) => {
    const named = splitProvider(values[`${which}Provider`]);
    const support = parseSupport(values[`${which}Support`]);
    const ispFields = fieldsOf(ispSections[index]);
    const fromIsp = (re) => ispFields.find((f) => re.test(f.key || '') && !f.redacted)?.value || '';
    return {
      provider: named.provider || fromIsp(/^provider$/i),
      circuit: named.circuit || fromIsp(/^circuit id$/i),
      supportText: values[`${which}Support`] || '',
      ...support,
      portal: support.portal || (fromIsp(/support portal/i).match(/https?:\/\/\S+/) || [null])[0],
      sectionId: ispSections[index]?.id || null,
      sectionTitle: ispSections[index]?.title || null,
    };
  };
  const primary = provider('primary', 0);
  const secondary = provider('secondary', 1);
  return {
    sectionId: section?.id || null,
    primary,
    secondary,
    hasSecondary: Boolean(secondary.provider || secondary.supportText || secondary.sectionId),
    sdwan: values.sdwan || '',
    sts: values.sts || '',
    knownIssues: values.knownIssues || '',
    demarc: values.demarc || '',
    extra,
  };
}

/** Lower-cased text a site is found by: its name, region, and providers. */
export function siteSearchText(site) {
  const q = quickLook(site);
  return [site?.name, site?.heading, site?.region, site?.country, q.primary.provider, q.secondary.provider, q.primary.circuit, q.secondary.circuit]
    .filter(Boolean).join(' ').toLowerCase();
}

export const GROUPS = [
  ['canada', 'Canada'],
  ['international', 'International'],
  ['other', 'Other'],
];

/** Sites grouped for the list: [{ id, label, sites }] (empty groups left out). */
export function groupSites(sites, query = '') {
  const q = String(query || '').trim().toLowerCase();
  const shown = (sites || []).filter((s) => !q || siteSearchText(s).includes(q));
  return GROUPS
    .map(([id, label]) => ({ id, label, sites: shown.filter((s) => (s.group || 'other') === id) }))
    .filter((g) => g.sites.length);
}

/** '2026-01-15T12:00:00.000Z' → '15 Jan 2026' (the page's own way of writing dates). */
export function formatIspDate(value) {
  if (!value) return '';
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? `${value}T12:00:00Z` : value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-CA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
