/**
 * Emergency ISP information (QA 12-15 item 3): the secret rule.
 *
 * The ISP sheets name where a credential lives ("Vault: <entry>") but never
 * hold it. One rule decides, by the NAME of a field or a table column, whether
 * its value is a credential; such values are never imported, stored, returned
 * or accepted on edit. Only the vault entry's name may stand in its place.
 *
 *   secret:     password, passcode, passphrase, passwd, PIN, PSK, pre-shared,
 *               secret, token, credential, security / verification code,
 *               "<api|access|private|wi-fi|network|license|…> key"
 *   NOT secret: "Key holder", device names that happen to contain "key"
 *               ("CloudKey+"), a bare "key" with no credential word before it,
 *               "PPPoE username", "Pass-through …"
 *
 * A value can also give itself away ("Password: …", "PIN = …") under an
 * innocent name; findInlineSecret() catches that shape, and such a value is
 * dropped as a whole.
 */

const SECRET_NAME_PATTERNS = [
  /\bpass(?:word|code|phrase|wd)s?\b/i,
  /\bpins?\b/i,
  /\bpsks?\b/i,
  /\bpre-?shared\b/i,
  /\bsecrets?\b/i,
  /\btokens?\b/i,
  /\bcredentials?\b/i,
  /\b(?:security|verification)\s*(?:codes?|answers?)\b/i,
  /\b(?:api|access|private|secret|license|licence|product|activation|recovery|encryption|ssh|wpa2?|wpa3|wi-?fi|wireless|network|auth(?:entication)?|shared|security)[\s_-]*keys?\b/i,
];

// Never secret, whatever the patterns above say.
const NOT_SECRET_PATTERNS = [
  /\bkey\s*holders?\b/i,
  /\bno secrets\b/i,
];

/** Is a field / column with this name a credential? */
export function isSecretName(name) {
  const text = String(name || '').replace(/\*+/g, ' ').trim();
  if (!text) return false;
  if (NOT_SECRET_PATTERNS.some((re) => re.test(text))) return false;
  return SECRET_NAME_PATTERNS.some((re) => re.test(text));
}

// "Password: x", "PIN = 1234", "pre-shared key is x". A placeholder ("<…>") or "never …" is not a value.
const INLINE_SECRET_RE = /\b(?:pass(?:word|code|phrase|wd)|pins?|psks?|pre-?shared\s+keys?|security\s+codes?|verification\s+codes?|secrets?|api\s+keys?|network\s+keys?|wi-?fi\s+keys?|wireless\s+keys?)\b\s*(?:(?:is|=|:)\s*)(?![<[(]|never\b|n\/a\b|none\b|stored\b|in the vault\b|see\b|vault\b)[^\s<]\S*/i;

/** Does a free-text value spell out a credential? Returns the label it used (never the value), or null. */
export function findInlineSecret(value) {
  const text = String(value ?? '');
  if (!text) return null;
  const m = text.match(INLINE_SECRET_RE);
  if (!m) return null;
  return m[0].split(/\s*(?:\bis\b|=|:)\s*/i)[0].trim().toLowerCase();
}

const VAULT_RE = /vault:\s*(.+?)(?:\s+[—–]\s+|\s+-\s+|\s+·\s+|\s*\|\s*|$)/i;

/**
 * The vault entry a secret field points at, from its source value. A
 * placeholder ("<entry name>") or a sentence ("never store …") is no name.
 */
export function vaultEntryName(value) {
  const text = String(value ?? '').replace(/\*+/g, '').trim();
  const m = text.match(VAULT_RE);
  if (!m) return null;
  const name = m[1].trim().replace(/[.;,]+$/, '');
  if (!name || /^</.test(name) || /^never\b/i.test(name) || /^(?:n\/a|none|tbd)$/i.test(name)) return null;
  if (findInlineSecret(name)) return null;
  return name.slice(0, 300);
}

/**
 * Remove anything secret from a list of sections IN PLACE-free fashion
 * (returns new objects). Used by the importer, by the response serializer
 * (defence in depth: a row written before the rule changed still never leaves
 * the server with a secret in it) and before every write.
 *
 * @param sections   [{ id, title, blocks: [...] }]
 * @param onDrop     ({ section, field, reason }) => void
 */
export function redactSections(sections, onDrop = () => {}) {
  return (Array.isArray(sections) ? sections : []).map((section) => {
    const sectionTitle = section?.title || '';
    const blocks = (Array.isArray(section?.blocks) ? section.blocks : []).map((block) => redactBlock(block, (field, reason) => onDrop({ section: sectionTitle, field, reason })));
    return { ...section, blocks };
  });
}

function redactBlock(block, drop) {
  if (!block || typeof block !== 'object') return block;
  if (block.type === 'fields') {
    const fields = (Array.isArray(block.fields) ? block.fields : []).map((f) => {
      const key = String(f?.key ?? '');
      if (isSecretName(key) || (f?.redacted && !String(f?.value ?? '').trim())) {
        const had = String(f?.value ?? '').trim() !== '';
        if (had) drop(key, 'secret field name');
        const vault = f?.redacted ? (f.vault && !findInlineSecret(f.vault) ? String(f.vault) : null) : vaultEntryName(f?.value);
        return { key, redacted: true, vault: vault || null };
      }
      const inline = findInlineSecret(f?.value);
      if (inline) {
        drop(key, `value spells out a ${inline}`);
        return { key, redacted: true, vault: vaultEntryName(f?.value) };
      }
      return { key, value: String(f?.value ?? '') };
    });
    return { ...block, fields };
  }
  if (block.type === 'table') {
    const columns = Array.isArray(block.columns) ? block.columns.map((c) => String(c ?? '')) : [];
    const secretIdx = new Set(columns.map((c, i) => (isSecretName(c) ? i : -1)).filter((i) => i >= 0));
    const redactedColumns = [...new Set([...(Array.isArray(block.redactedColumns) ? block.redactedColumns : []), ...columns.filter((_, i) => secretIdx.has(i))])];
    for (const i of secretIdx) drop(columns[i], 'secret column name');
    const keep = (row) => row.filter((_, i) => !secretIdx.has(i));
    const rows = (Array.isArray(block.rows) ? block.rows : []).map((row) => keep(Array.isArray(row) ? row : []).map((cell, i, all) => {
      // A row labelled as a credential in its first cell ("| Wi-Fi password | … |"): only the label stays.
      if (i > 0 && isSecretName(all[0])) {
        if (String(cell ?? '').trim()) drop(String(all[0]), 'secret field name');
        return '';
      }
      const inline = findInlineSecret(cell);
      if (inline) {
        drop(keep(columns)[i] || `column ${i + 1}`, `value spells out a ${inline}`);
        return '';
      }
      return String(cell ?? '');
    }));
    const out = { ...block, columns: keep(columns), rows };
    if (redactedColumns.length) out.redactedColumns = redactedColumns; else delete out.redactedColumns;
    return out;
  }
  if (block.type === 'list') {
    const items = [];
    for (const item of Array.isArray(block.items) ? block.items : []) {
      const inline = findInlineSecret(item);
      if (inline) { drop(block.title || 'list item', `value spells out a ${inline}`); continue; }
      items.push(String(item ?? ''));
    }
    return { ...block, items };
  }
  if (block.type === 'text' || block.type === 'note') {
    const inline = findInlineSecret(block.text);
    if (inline) {
      drop(block.title || 'text', `value spells out a ${inline}`);
      return { ...block, text: '' };
    }
    return { ...block, text: String(block.text ?? '') };
  }
  return block;
}

/**
 * The edit guard: what in a submitted section would put a secret on the page.
 * Returns [{ field, reason }] — names only, never values. Empty = fine.
 */
export function findSecretsInSection(section) {
  const problems = [];
  for (const block of Array.isArray(section?.blocks) ? section.blocks : []) {
    if (block?.type === 'fields') {
      for (const f of Array.isArray(block.fields) ? block.fields : []) {
        const key = String(f?.key ?? '');
        if (isSecretName(key) && String(f?.value ?? '').trim()) problems.push({ field: key, reason: 'This field is for the vault entry name only' });
        else if (findInlineSecret(f?.value)) problems.push({ field: key, reason: 'The value looks like a credential' });
        if (f?.vault && findInlineSecret(f.vault)) problems.push({ field: key, reason: 'The vault entry name looks like a credential' });
      }
    } else if (block?.type === 'table') {
      const columns = Array.isArray(block.columns) ? block.columns : [];
      columns.forEach((c, i) => {
        if (isSecretName(c) && (block.rows || []).some((r) => String(r?.[i] ?? '').trim())) problems.push({ field: String(c), reason: 'This column cannot hold values' });
      });
      (block.rows || []).forEach((r) => (Array.isArray(r) ? r : []).forEach((cell, i, all) => {
        if (i > 0 && isSecretName(all[0]) && String(cell ?? '').trim()) problems.push({ field: String(all[0]), reason: 'This row is for the vault entry name only' });
        else if (findInlineSecret(cell)) problems.push({ field: String(columns[i] ?? `column ${i + 1}`), reason: 'The value looks like a credential' });
      }));
    } else if (block?.type === 'list') {
      (block.items || []).forEach((item) => { if (findInlineSecret(item)) problems.push({ field: block.title || 'list', reason: 'An item looks like a credential' }); });
    } else if (block?.type === 'text' || block?.type === 'note') {
      if (findInlineSecret(block.text)) problems.push({ field: block.title || 'text', reason: 'The text looks like a credential' });
    }
  }
  return problems;
}
