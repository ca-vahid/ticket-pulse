/**
 * Emergency ISP information (QA 12-15 item 3): the secret rule.
 *
 * The ISP sheets name where a credential lives ("Vault: <entry>") but never
 * hold it. One rule decides, by the NAME of a field, a table column or a
 * table row's first cell, whether its value is a credential; such values are
 * never imported, stored, returned or accepted on edit. Only the vault entry's
 * name may stand in its place.
 *
 *   secret:     password, passcode, passphrase / pass phrase, passwd, pw, pwd,
 *               pass, PIN, NIP, PUK, PSK, pre-shared, secret, token,
 *               credential(s), creds, community string, mot de passe, clé,
 *               security / verification / alarm / door / gate / access /
 *               unlock / entry / keypad / disarm code,
 *               "<api|access|private|wi-fi|network|wep|wpa|vpn|ike|tunnel|…> key"
 *   NOT secret: the phrases "key holder", "pass-through", "bypass" are taken
 *               out first and the REST is tested ("Key holder PIN" is still a
 *               secret); device names containing "key" ("CloudKey+"); a bare
 *               "key"; "PPPoE username"; "Login URL".
 *
 * A value can also give itself away ("Password: …", "PIN = …", "Login:
 * admin/…") under any name, and so can a label or a title; findInlineSecret()
 * catches that shape. A placeholder after the separator ("<entry name>",
 * "never stored here", "see the vault", "n/a") is not a value — but only when
 * the whole remainder reads as one: "Never$ay1" and "(abc)x" are values.
 *
 * Keep frontend/src/utils/ispFormat.js (isSecretName) in step with this file.
 */

// Phrases that are not credentials, taken out before a name or a text is tested (the REST is still tested).
const NOT_SECRET_PHRASES = [
  /\bkey\s*holders?\b/gi, /\bno secrets\b/gi, /\bpass[\s-]?through\b/gi, /\bby-?pass(?:es|ed|ing)?\b/gi,
  /\bpin[\s-]?outs?\b/gi, /\bpins?\s+\d{1,2}\b/gi, /\bpin\s*(?:assignments?|layouts?|headers?|counts?)\b/gi,
  /\b(?:hall|parking|boarding|visitor|bus|transit|day|season)\s+pass(?:es)?\b/gi, /\btoken[\s-]?rings?\b/gi,
];
const exempt = (text) => NOT_SECRET_PHRASES.reduce((t, re) => t.replace(re, (m) => ' '.repeat(m.length)), String(text ?? ''));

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

/** Is a field / column / row with this name a credential? */
export function isSecretName(name) {
  const text = exempt(String(name || '').replace(/\*+/g, ' ')).trim();
  if (!text) return false;
  return SECRET_NAME_PATTERNS.some((re) => re.test(text));
}

// Labels that, followed by ":", "=", " is " or a spaced dash, introduce a credential.
const INLINE_LABEL = [
  'pass(?:word|code|phrase|wd|wrd)s?', 'pass\\s+phrases?', 'pwd', 'pw', 'pass', 'pins?', 'nip', 'puk\\d?', 'psks?',
  'pre-?shared(?:\\s+keys?)?', 'secrets?', 'tokens?', 'credentials?', 'creds', 'community\\s+strings?', 'snmp\\s+community', 'mot\\s+de\\s+passe', 'cl[ée]s?',
  `(?:${CODE_WORDS})\\s*${CODE_SUFFIX}`, `(?:${KEY_WORDS})\\s+keys?`,
].join('|');
const INLINE_RE = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${INLINE_LABEL})\\s*(?::|=|\\bis\\b|\\s[-–—]\\s)\\s*`, 'giu');
const LOGIN_RE = /(?:^|[^\p{L}\p{N}])(?:log[io]n|user(?:name)?)\s*(?::|=|\bis\b)\s*/giu;

// Two or more words of letters only (no digits, no symbols): an instruction, not a value.
const SENTENCE_RE = /^[\p{L}'’]+(?:[\s,;:]+[\p{L}'’]+)+[\s.!]*$/u;
// A vault entry's name: words of letters with - _ . inside (no digits: "ISP-Calgary", not "Hunter2").
const VAULT_NAME_RE = /^[\p{L}][\p{L}._-]*(?:\s+[\p{L}][\p{L}._-]*)*/u;
const INSTRUCTION_RE = /^(?:never|see|stored|kept|ask|refer|request|obtain|contact|held|managed|available|provided|use|check|do\s+not|don'?t)\b/iu;

/** What may follow a placeholder: nothing, punctuation, a separator and another placeholder, or a letters-only sentence. */
function restIsHarmless(rest, depth) {
  const t = String(rest ?? '').trim();
  if (/^[\s.,;:!)\]]*$/.test(t)) return true;
  if (depth > 6) return false;
  const sep = t.match(/^(?:[·|—–,;:]|-(?=\s))\s*/);
  const after = sep ? t.slice(sep[0].length) : t;
  return SENTENCE_RE.test(after) || isPlaceholder(after, depth + 1);
}

/**
 * Does what follows a credential label read as a placeholder, not as a value?
 * Only when the WHOLE text is harmless: a placeholder ("<entry name>", "(in
 * the vault)", "n/a", "not used", "—", "in the vault", "🔐 …", "Vault: Name",
 * "see vault entry ISP-Calgary") followed by nothing, punctuation, a separator
 * and another placeholder, or a sentence of letters-only words; or a
 * letters-only instruction ("never store it here"). "n/a Hunter2", "use
 * Hunter2" and "<vault entry> Hunter2" are values.
 */
export function isPlaceholder(rest, depth = 0) {
  const r = String(rest ?? '').trim();
  if (!r) return true;
  if (depth > 6) return false;
  let m;
  // "see (the) vault (entry) Name" / "Vault: Name" — the name may hold - _ . but no digits.
  if ((m = r.match(/^(?:(?:see|use|check|refer\s+to)\s+)?(?:the\s+)?(?:vault|1password|keepass|bitwarden)(?![\p{L}\p{N}])(?:\s+entry)?\s*:?\s*/iu)) && m[0].trim()) {
    const tail = r.slice(m[0].length);
    const name = tail.match(VAULT_NAME_RE);
    return restIsHarmless(name ? tail.slice(name[0].length) : tail, depth);
  }
  if ((m = r.match(/^<[^<>]*>/))) return restIsHarmless(r.slice(m[0].length), depth);
  // "(in the vault)", "(n/a)": letters only inside the brackets.
  if ((m = r.match(/^\((?:in|see|stored|kept|ask|vault|n\/a|none|not)(?![\p{L}])[\p{L}\s/'’]*\)/iu))) return restIsHarmless(r.slice(m[0].length), depth);
  if ((m = r.match(/^(?:n\/a|none|tbd|tba|unknown|not\s+(?:set|applicable|used|recorded|stored|documented))(?![\p{L}\p{N}])/iu))) return restIsHarmless(r.slice(m[0].length), depth);
  if ((m = r.match(/^(?:-+|—|–)/))) return restIsHarmless(r.slice(m[0].length), depth);
  if ((m = r.match(/^in\s+(?:the\s+)?vault\b/i))) return restIsHarmless(r.slice(m[0].length), depth);
  if ((m = r.match(/^🔐\s*/u))) {
    const tail = r.slice(m[0].length);
    return !tail.trim() || isPlaceholder(tail, depth + 1);
  }
  if (INSTRUCTION_RE.test(r)) return SENTENCE_RE.test(r);
  return false;
}

/** A "host/path" (an address or a URL path), not a "user/value" pair. */
const looksLikeHost = (s) => /^https?:/i.test(s) || s.includes('.') || s.includes(':');

/** Does a free text spell out a credential? Returns the label it used (never the value), or null. */
export function findInlineSecret(value) {
  const text = exempt(String(value ?? ''));
  if (!text.trim()) return null;
  INLINE_RE.lastIndex = 0;
  let m;
  while ((m = INLINE_RE.exec(text))) {
    const rest = text.slice(m.index + m[0].length);
    if (!isPlaceholder(rest)) return m[1].replace(/\s+/g, ' ').toLowerCase();
  }
  // "Login: admin/value", "Username = admin / value": the whole remainder after the slash is the value.
  LOGIN_RE.lastIndex = 0;
  while ((m = LOGIN_RE.exec(text))) {
    const rest = text.slice(m.index + m[0].length);
    const pair = rest.match(/^([^\s/]+)\s*\/\s*([\s\S]*)$/);
    if (!pair || looksLikeHost(pair[1]) || pair[2].startsWith('/')) continue;
    if (!isPlaceholder(pair[2])) return 'login';
  }
  return null;
}

/** A label or title that spells out a credential is replaced by this, and reported by kind only. */
export const REMOVED_LABEL = 'Label removed (it held a secret)';

const VAULT_RE = /vault:\s*(.+?)(?:\s+[—–]\s+|\s+-\s+|\s+·\s+|\s*\|\s*|$)/i;
const SECRET_WORD_AFTER_PUNCT = new RegExp(`[,;]\\s*(?=(?:${INLINE_LABEL}|login|user(?:name)?)\\b)`, 'i');

/**
 * The vault entry a secret field points at, from its source value. A
 * placeholder ("<entry name>") or a sentence ("never store …") is no name; the
 * name is cut before ", password …"-style tails, and a name that itself reads
 * as a credential label or value is no name either.
 */
export function vaultEntryName(value) {
  const text = String(value ?? '').replace(/\*\*/g, '').trim();
  const m = text.match(VAULT_RE);
  if (!m) return null;
  let name = m[1].split(SECRET_WORD_AFTER_PUNCT)[0].trim().replace(/[.;,]+$/, '');
  if (!name || /^</.test(name) || /^never\b/i.test(name) || /^(?:n\/a|none|tbd)$/i.test(name)) return null;
  if (findInlineSecret(name) || isSecretName(name)) return null;
  name = name.slice(0, 300);
  return name;
}

const isVaultReference = (cell) => /^\W*vault\s*:/iu.test(String(cell ?? '').trim());

/**
 * Remove anything secret from a list of sections (returns new objects).
 * Used by the importer, by the response serializer (defence in depth: a row
 * written before the rule changed still never leaves the server with a secret
 * in it) and before every write.
 *
 * @param sections   [{ id, title, blocks: [...] }]
 * @param onDrop     ({ section, field, reason }) => void — `field` is a name from the sheet, or a fixed
 *                   phrase ("a row label", "a column label", "a block title", "a section title")
 *                   when the name itself held the secret. Never a value.
 * @param extraSecret (sectionTitle, name) => boolean — names an admin marked secret for this import
 */
export function redactSections(sections, onDrop = () => {}, extraSecret = () => false) {
  return (Array.isArray(sections) ? sections : []).map((section) => {
    let title = section?.title ?? '';
    if (findInlineSecret(title)) {
      onDrop({ section: 'a section title', field: 'a section title', reason: 'the title spelled out a secret' });
      title = REMOVED_LABEL;
    }
    const out = { ...section, title };
    if (section?.heading && findInlineSecret(section.heading)) out.heading = null;
    const secretName = (name) => isSecretName(name) || extraSecret(section?.title ?? '', name);
    const drop = (field, reason) => onDrop({ section: title, field, reason });
    out.blocks = (Array.isArray(section?.blocks) ? section.blocks : []).map((block) => redactBlock(block, drop, secretName));
    return out;
  });
}

function cleanLabel(label, kind, drop) {
  const text = String(label ?? '');
  if (findInlineSecret(text)) {
    drop(kind, 'the label spelled out a secret');
    return REMOVED_LABEL;
  }
  return text;
}

function redactBlock(block, drop, secretName) {
  if (!block || typeof block !== 'object') return block;
  const base = { ...block };
  if (base.title) base.title = cleanLabel(base.title, 'a block title', drop);
  if (block.type === 'fields') {
    base.fields = (Array.isArray(block.fields) ? block.fields : []).map((f) => {
      const key = cleanLabel(f?.key, 'a row label', drop);
      const value = String(f?.value ?? '');
      if (secretName(f?.key ?? '') || (f?.redacted && !value.trim())) {
        if (value.trim()) drop(key === REMOVED_LABEL ? 'a row label' : key, 'secret field name');
        const vault = f?.redacted && !value.trim()
          ? (f.vault && !findInlineSecret(f.vault) && !isSecretName(f.vault) ? String(f.vault) : null)
          : vaultEntryName(value);
        return { key, redacted: true, vault: vault || null };
      }
      const inline = findInlineSecret(value);
      if (inline) {
        drop(key === REMOVED_LABEL ? 'a row label' : key, `value spells out a ${inline}`);
        return { key, redacted: true, vault: vaultEntryName(value) };
      }
      return { key, value };
    });
    return base;
  }
  if (block.type === 'table') {
    const columnsIn = Array.isArray(block.columns) ? block.columns.map((c) => String(c ?? '')) : [];
    const secretIdx = new Set(columnsIn.map((c, i) => (secretName(c) ? i : -1)).filter((i) => i >= 0));
    for (const i of secretIdx) drop(findInlineSecret(columnsIn[i]) ? 'a column label' : columnsIn[i], 'secret column name');
    const keep = (row) => row.filter((_, i) => !secretIdx.has(i));
    const columns = keep(columnsIn).map((c) => cleanLabel(c, 'a column label', drop));
    const redactedColumns = [...new Set([
      ...(Array.isArray(block.redactedColumns) ? block.redactedColumns : []),
      ...columnsIn.filter((_, i) => secretIdx.has(i)),
    ].map((c) => (findInlineSecret(c) ? 'a column' : String(c))))];
    base.rows = (Array.isArray(block.rows) ? block.rows : []).map((rowIn) => {
      const row = keep(Array.isArray(rowIn) ? rowIn : []);
      const labelIsSecret = secretName(row[0] ?? '');
      return row.map((cell, i) => {
        const text = String(cell ?? '');
        if (i === 0) return cleanLabel(text, 'a row label', drop);
        // A row labelled as a credential ("| Wi-Fi password | … |"): only its value cell goes;
        // a vault reference there keeps just the entry's name. Other cells stay.
        if (i === 1 && labelIsSecret) {
          if (!text.trim()) return '';
          const vault = isVaultReference(text) ? vaultEntryName(text) : null;
          if (!isVaultReference(text) || findInlineSecret(text)) drop(findInlineSecret(row[0]) ? 'a row label' : String(row[0]), 'secret field name');
          return vault ? `🔐 Vault: ${vault}` : '';
        }
        const inline = findInlineSecret(text);
        if (inline) {
          drop(columns[i] || `column ${i + 1}`, `value spells out a ${inline}`);
          return '';
        }
        return text;
      });
    });
    base.columns = columns;
    if (redactedColumns.length) base.redactedColumns = redactedColumns; else delete base.redactedColumns;
    return base;
  }
  if (block.type === 'list') {
    const items = [];
    const levels = [];
    const levelsIn = Array.isArray(block.levels) ? block.levels : [];
    (Array.isArray(block.items) ? block.items : []).forEach((item, i) => {
      const inline = findInlineSecret(item);
      if (inline) { drop(base.title || 'a list item', `value spells out a ${inline}`); return; }
      items.push(String(item ?? ''));
      levels.push(Math.max(0, Math.min(6, Number(levelsIn[i]) || 0)));
    });
    base.items = items;
    if (levels.some((l) => l > 0)) base.levels = levels; else delete base.levels;
    return base;
  }
  if (block.type === 'text' || block.type === 'note') {
    const inline = findInlineSecret(block.text);
    if (inline) {
      drop(base.title || 'text', `value spells out a ${inline}`);
      base.text = '';
      return base;
    }
    base.text = String(block.text ?? '');
    return base;
  }
  return base;
}

/**
 * The edit guard: what in a submitted section would put a secret on the page.
 * Returns [{ field, reason }] — names (or a fixed phrase when the name itself
 * is the problem), never values. Empty = fine.
 */
export function findSecretsInSection(section) {
  const problems = [];
  const label = (text, kind) => (findInlineSecret(text) ? kind : String(text ?? ''));
  if (findInlineSecret(section?.title)) problems.push({ field: 'the section title', reason: 'The title looks like a credential' });
  for (const block of Array.isArray(section?.blocks) ? section.blocks : []) {
    if (block?.title && findInlineSecret(block.title)) problems.push({ field: 'a part title', reason: 'The title looks like a credential' });
    if (block?.type === 'fields') {
      for (const f of Array.isArray(block.fields) ? block.fields : []) {
        const key = String(f?.key ?? '');
        const name = label(key, 'a row label');
        if (findInlineSecret(key)) problems.push({ field: 'a row label', reason: 'The label looks like a credential' });
        if (isSecretName(key) && String(f?.value ?? '').trim()) problems.push({ field: name, reason: 'This field is for the vault entry name only' });
        else if (findInlineSecret(f?.value)) problems.push({ field: name, reason: 'The value looks like a credential' });
        if (f?.vault && (findInlineSecret(f.vault) || isSecretName(f.vault))) problems.push({ field: name, reason: 'The vault entry name looks like a credential' });
      }
    } else if (block?.type === 'table') {
      const columns = Array.isArray(block.columns) ? block.columns : [];
      columns.forEach((c, i) => {
        if (findInlineSecret(c)) problems.push({ field: 'a column label', reason: 'The label looks like a credential' });
        if (isSecretName(c) && (block.rows || []).some((r) => String(r?.[i] ?? '').trim())) problems.push({ field: label(c, 'a column label'), reason: 'This column cannot hold values' });
      });
      (block.redactedColumns || []).forEach((c) => { if (findInlineSecret(c)) problems.push({ field: 'a column label', reason: 'The label looks like a credential' }); });
      (block.rows || []).forEach((r) => (Array.isArray(r) ? r : []).forEach((cell, i, all) => {
        const text = String(cell ?? '');
        if (i === 0 && findInlineSecret(text)) problems.push({ field: 'a row label', reason: 'The label looks like a credential' });
        else if (i === 1 && isSecretName(all[0]) && text.trim() && (!isVaultReference(text) || findInlineSecret(text))) {
          problems.push({ field: label(all[0], 'a row label'), reason: 'This row is for the vault entry name only' });
        } else if (i > 0 && findInlineSecret(text)) problems.push({ field: label(columns[i] ?? `column ${i + 1}`, 'a column label'), reason: 'The value looks like a credential' });
      }));
    } else if (block?.type === 'list') {
      (block.items || []).forEach((item) => { if (findInlineSecret(item)) problems.push({ field: 'a list item', reason: 'An item looks like a credential' }); });
    } else if (block?.type === 'text' || block?.type === 'note') {
      if (findInlineSecret(block.text)) problems.push({ field: 'text', reason: 'The text looks like a credential' });
    }
  }
  return problems;
}

/**
 * Remove one field's values from a stored structure (a site's sections, or a
 * history snapshot that holds sections or a single section), wherever that
 * field appears: field rows by key, table columns by name, table rows by their
 * first cell. `sectionTitle` narrows it to one section. Returns { value, count }.
 */
export function scrubField(node, field, sectionTitle = null) {
  const want = String(field || '').trim().toLowerCase();
  const inSection = String(sectionTitle || '').trim().toLowerCase();
  let count = 0;
  const same = (a) => String(a ?? '').trim().toLowerCase() === want;
  const scrubSection = (section) => {
    if (inSection && String(section.title || '').trim().toLowerCase() !== inSection) return section;
    return {
      ...section,
      blocks: section.blocks.map((b) => {
        if (b?.type === 'fields' && Array.isArray(b.fields)) {
          return {
            ...b,
            fields: b.fields.map((f) => {
              if (!same(f?.key)) return f;
              if (String(f?.value ?? '').trim() || f?.vault) count += 1;
              return { key: f.key, redacted: true, vault: null };
            }),
          };
        }
        if (b?.type === 'table' && Array.isArray(b.columns)) {
          const idx = b.columns.findIndex(same);
          let rows = Array.isArray(b.rows) ? b.rows : [];
          let { columns } = b;
          let redactedColumns = b.redactedColumns;
          if (idx >= 0) {
            count += rows.filter((r) => String(r?.[idx] ?? '').trim()).length;
            columns = columns.filter((_, i) => i !== idx);
            rows = rows.map((r) => (Array.isArray(r) ? r.filter((_, i) => i !== idx) : r));
            redactedColumns = [...new Set([...(redactedColumns || []), b.columns[idx]])];
          }
          rows = rows.map((r) => {
            if (!Array.isArray(r) || !same(r[0])) return r;
            if (r.slice(1).some((c) => String(c ?? '').trim())) count += 1;
            return r.map((c, i) => (i === 0 ? c : ''));
          });
          return { ...b, columns, rows, ...(redactedColumns ? { redactedColumns } : {}) };
        }
        return b;
      }),
    };
  };
  const walk = (n) => {
    if (Array.isArray(n)) return n.map(walk);
    if (n && typeof n === 'object') {
      if (Array.isArray(n.blocks)) return scrubSection(n);
      return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, walk(v)]));
    }
    return n;
  };
  const value = walk(node);
  return { value, count };
}
