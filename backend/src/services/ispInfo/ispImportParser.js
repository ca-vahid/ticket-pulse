import { createHash } from 'node:crypto';
import { findInlineSecret, isSecretName, redactSections } from './ispSecrets.js';

/**
 * Emergency ISP information (QA 12-15 item 3): the Confluence export parser.
 *
 * Pure: text in, { sites, dropped, counts } out. Nothing is summarised away —
 * every table row, list item and paragraph of a site page is kept verbatim
 * (markdown <br> becomes a line break, "\|" a bar, **bold** markers go; links,
 * phone numbers, ids and addresses stay exactly as written). Secrets are
 * removed HERE, before anything is stored or returned (ispSecrets.js), and
 * `dropped` names what was removed — field names only, never values.
 *
 * Shape of the export (headings vary in level and numbering from page to page):
 *
 *   # Title
 *   ## Contents            - [Site, PR](#anchor)   ← the list of site pages
 *   ## Site, PR            ← a site starts at a heading named in Contents
 *   > Page info  Owner: … · Last verified: … · Next review: …
 *   > No secrets on this page …                     (boilerplate, skipped)
 *   #### 1) Site Summary   ← a SECTION: numbered "N) …", or an unnumbered
 *   ##### Firewall            heading at the section's level or above;
 *   | Field | Value |         deeper headings and **bold** lines title BLOCKS
 *
 * Section → blocks: 'fields' (Field | Value tables, and two-column tables
 * whose header row is itself data), 'table' (columns + rows), 'list', 'text',
 * 'note' (a block quote). Fully blank table rows and blank list items are
 * skipped (counted in counts.blankRowsSkipped).
 */

const CANADA = {
  BC: 'British Columbia', AB: 'Alberta', SK: 'Saskatchewan', MB: 'Manitoba', ON: 'Ontario', QC: 'Quebec', NB: 'New Brunswick',
  NS: 'Nova Scotia', PE: 'Prince Edward Island', NL: 'Newfoundland and Labrador', YT: 'Yukon', NT: 'Northwest Territories', NU: 'Nunavut',
};

// Headings that always title a block inside the current section, whatever their level.
const BLOCK_TITLE_RE = /(interface mapping|^firewall$|provider\s*&\s*circuit|technical details|optional|conditional)/i;
const NUMBERED_RE = /^(\d+)\s*[).:-]\s*(.+)$/;

const clamp = (s, max) => String(s ?? '').slice(0, max);

export const normalizeName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120).replace(/-+$/, '') || 'site';
}

// A UTF-8 byte-order mark at the start of an uploaded file.
const BOM_RE = new RegExp('^' + String.fromCharCode(0xfeff));

const NAMED_ENTITIES = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—', middot: '·', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', amp: '&' };

/** Common HTML entities as characters (&amp; last, so "&amp;lt;" stays "&lt;"). */
export function decodeEntities(s) {
  return String(s ?? '')
    .replace(/&#(\d{1,6});/g, (m, n) => { const c = Number(n); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m; })
    .replace(/&#x([0-9a-f]{1,6});/gi, (m, h) => { const c = parseInt(h, 16); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m; })
    .replace(/&([a-z]+);/gi, (m, name) => (name.toLowerCase() !== 'amp' && NAMED_ENTITIES[name.toLowerCase()] !== undefined ? NAMED_ENTITIES[name.toLowerCase()] : m))
    .replace(/&amp;/gi, '&');
}

/**
 * A markdown cell or line as plain verbatim text: <br> → line break, "\|" →
 * "|", entities decoded, and "**" unwrapped only around non-empty text (so
 * masked numbers like "****1234" and IDs like "NWF_0001_A" stay as written).
 */
export function cleanText(s) {
  return decodeEntities(String(s ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\\\|/g, '|')
    .replace(/(?<!\*)\*\*(?=[^*\s])(.+?)(?<=[^*\s])\*\*(?!\*)/g, '$1'))
    .split('\n')
    .map((line) => line.replace(/\s+$/g, '').replace(/^\s+/g, ''))
    .join('\n')
    .trim();
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\' && s[i + 1] === '|') { cur += '\\|'; i += 1; continue; }
    if (s[i] === '|') { cells.push(cur); cur = ''; continue; }
    cur += s[i];
  }
  cells.push(cur);
  return cells.map(cleanText);
}

const isSeparatorRow = (line) => /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line.trim());
const isHeading = (line) => /^#{1,6}\s+\S/.test(line);
const headingOf = (line) => {
  const m = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
  return m ? { level: m[1].length, text: cleanText(m[2]).replace(/^\*+|\*+$/g, '').trim() } : null;
};
const isRule = (line) => /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line);
const isListItem = (line) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(line) || /^\s*[-*+]\s*$/.test(line);
const listText = (line) => cleanText(line.replace(/^\s*(?:[-*+]|\d+[.)])(?:\s+|$)/, ''));
const boldTitle = (line) => {
  const m = line.trim().match(/^\*\*([^*]+)\*\*:?$/);
  return m ? cleanText(m[1]) : null;
};

/** Contents list: the site names, in order. */
function contentsNames(lines) {
  const names = [];
  let inContents = false;
  for (const line of lines) {
    const h = isHeading(line) ? headingOf(line) : null;
    if (h) {
      if (inContents) break;
      inContents = /^contents$/i.test(h.text);
      continue;
    }
    if (!inContents) continue;
    const m = line.match(/^\s*[-*+]\s+\[([^\]]+)\]\(#[^)]*\)/) || line.match(/^\s*[-*+]\s+(.+)$/);
    if (m) names.push(cleanText(m[1]));
  }
  return names;
}

const PAGE_INFO_LABEL_RE = /[*_]*[ \t]*(Owner|Last verified|Next review)[ \t]*[*_]*[ \t]*:[ \t]*[*_]*/gi;
// Emphasis markers and separators at the edges of a value only; inside a value they stay.
const trimEdges = (s) => String(s ?? '').replace(/^[\s*_·]+|[\s*_·]+$/g, '');

/**
 * The "Page info" quote: owner / last verified / next review, read without
 * touching * or _ inside the values (only the markers around the labels and
 * at a value's edges go). Every other line of the quote is kept in `notes`.
 */
function parsePageInfo(lines) {
  const info = { owner: null, ownerText: null, lastVerified: null, nextReview: null, notes: [] };
  for (const raw of lines) {
    const line = String(raw ?? '');
    if (!line.trim() || /^[\s*_]*page info[\s*_:]*$/i.test(line)) continue;
    const labels = [...line.matchAll(PAGE_INFO_LABEL_RE)];
    if (!labels.length) {
      const note = cleanText(line);
      if (note) info.notes.push(note);
      continue;
    }
    const before = trimEdges(line.slice(0, labels[0].index));
    if (before) info.notes.push(cleanText(before));
    labels.forEach((m, k) => {
      const end = k + 1 < labels.length ? labels[k + 1].index : line.length;
      const value = trimEdges(cleanText(line.slice(m.index + m[0].length, end)));
      const label = m[1].toLowerCase();
      if (label === 'owner') info.ownerText = value || null;
      else if (label === 'last verified') info.lastVerified = value || null;
      else info.nextReview = value || null;
    });
  }
  if (info.ownerText) {
    const owner = trimEdges(info.ownerText.replace(/^<|>$/g, '').replace(/^<\s*[*_]*|[*_]*\s*>$/g, ''));
    info.owner = owner && !/^name$/i.test(owner) ? owner.slice(0, 200) : null;
  }
  return info;
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };

/** A full calendar date written as "15 Jan 2026" or "2026-02-11" → 'YYYY-MM-DD'; anything less → null. */
export function parseLooseDate(text) {
  const s = String(text || '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?\s+(\d{4})\b/);
  if (m) {
    const month = MONTHS[m[2].slice(0, 4).toLowerCase()] ?? MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (month === undefined) return null;
    return `${m[3]}-${String(month + 1).padStart(2, '0')}-${String(Number(m[1])).padStart(2, '0')}`;
  }
  return null;
}

function kindOf(section) {
  const t = section.title;
  if (/site summary/i.test(t)) return 'summary';
  if (/outage quick look/i.test(t)) return 'quicklook';
  if (/firewall\s*&\s*edge/i.test(t)) return 'firewall';
  if (/attachments/i.test(t)) return 'attachments';
  if (/\bisp\b/i.test(t) || section.blocks.some((b) => /provider\s*&\s*circuit/i.test(b.title || ''))) return 'isp';
  return 'other';
}

function regionFromAddress(sections) {
  for (const s of sections) {
    for (const b of s.blocks) {
      if (b.type !== 'fields') continue;
      for (const f of b.fields) {
        if (!/address/i.test(f.key) || !f.value) continue;
        for (const [code, name] of Object.entries(CANADA)) {
          if (new RegExp(`\\b${name}\\b`, 'i').test(f.value) || new RegExp(`(?:,|\\s)${code}\\b`).test(f.value)) return code;
        }
      }
    }
  }
  return null;
}

/**
 * Parse a Confluence export.
 * @returns {{ sites: object[], dropped: {site,section,field,reason}[], counts: object, sourceHash: string }}
 */
export function parseIspExport(input, { extraSecrets = [] } = {}) {
  const text = String(input ?? '').replace(BOM_RE, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const names = contentsNames(lines);
  const nameSet = new Set(names.map(normalizeName));
  let blankRowsSkipped = 0;

  // Site starts: a heading named in Contents; without a Contents list, a level 1–2
  // heading followed by a "Page info" block quote.
  const nextMeaningful = (from) => {
    for (let j = from; j < lines.length; j += 1) {
      if (!lines[j].trim() || isRule(lines[j])) continue;
      return lines[j];
    }
    return '';
  };
  // A level 1–2 unnumbered heading followed by a "Page info" quote looks like a site page.
  const looksLikeSitePage = (i) => {
    const h = headingOf(lines[i]);
    if (!h || h.level > 2 || NUMBERED_RE.test(h.text) || /^contents$/i.test(h.text)) return false;
    let j = i + 1;
    while (j < lines.length && (!lines[j].trim() || isRule(lines[j]))) j += 1;
    return /^\s*>/.test(lines[j] || '') && /page info/i.test(`${lines[j]} ${nextMeaningful(j + 1)}`);
  };
  const isSiteStart = (i) => {
    const h = headingOf(lines[i]);
    if (!h || /^contents$/i.test(h.text)) return false;
    if (nameSet.size) return nameSet.has(normalizeName(h.text));
    return looksLikeSitePage(i);
  };
  // With a Contents list, a page-like heading it does not name is merged into the site before it: say so.
  const headingWarnings = [];

  const rawSites = [];
  let site = null;
  let section = null;
  let pendingTitle = null;
  let blockSeq = 0;

  const ensureSection = () => {
    if (!section) {
      section = { title: 'Notes', heading: null, number: null, level: 99, blocks: [] };
      site.sections.push(section);
    }
    return section;
  };
  const pushBlock = (block) => {
    const s = ensureSection();
    blockSeq += 1;
    s.blocks.push({ id: `b${blockSeq}`, title: pendingTitle, ...block });
    pendingTitle = null;
  };
  // A sub-heading with nothing under it is kept as an empty titled block (nothing is lost).
  const flushPending = () => {
    if (pendingTitle && site) pushBlock({ type: 'text', text: '' });
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (isHeading(line) && isSiteStart(i)) {
      flushPending();
      const h = headingOf(line);
      site = { heading: h.text, sections: [], pageInfo: null, notes: [] };
      rawSites.push(site);
      section = null;
      pendingTitle = null;
      blockSeq = 0;
      i += 1;
      continue;
    }
    if (!site) { i += 1; continue; }

    if (!line.trim() || isRule(line)) { i += 1; continue; }

    // Block quote: page info, the boilerplate warning, or a note.
    if (/^\s*>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*>\s?/, '').replace(/^#{1,6}\s+/, ''));
        i += 1;
      }
      const joined = quote.join('\n');
      if (/page info/i.test(joined) && /owner[\s*_]*:/i.test(joined) && !site.pageInfo) {
        site.pageInfo = parsePageInfo(quote);
      } else if (/no secrets on this page/i.test(joined) && /do not store/i.test(joined)) {
        // The sheet's own boilerplate reminder; the tab shows its own.
      } else {
        const note = cleanText(quote.join('\n'));
        if (note) pushBlock({ type: 'note', text: note });
      }
      continue;
    }

    if (isHeading(line)) {
      const h = headingOf(line);
      if (nameSet.size && looksLikeSitePage(i)) headingWarnings.push({ heading: h.text, mergedInto: site.heading });
      const numbered = h.text.match(NUMBERED_RE);
      const forceBlock = !numbered && BLOCK_TITLE_RE.test(h.text) && section;
      flushPending();
      if (!forceBlock && (numbered || !section || h.level <= section.level)) {
        section = {
          title: numbered ? cleanText(numbered[2]) : h.text,
          heading: h.text,
          number: numbered ? numbered[1] : null,
          level: h.level,
          blocks: [],
        };
        site.sections.push(section);
        pendingTitle = null;
      } else {
        pendingTitle = h.text;
      }
      i += 1;
      continue;
    }

    const bold = boldTitle(line);
    if (bold) { flushPending(); pendingTitle = bold; i += 1; continue; }

    if (/^\s*\|/.test(line)) {
      const tableLines = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { tableLines.push(lines[i]); i += 1; }
      const hasSeparator = tableLines.length > 1 && isSeparatorRow(tableLines[1]);
      const header = hasSeparator ? splitRow(tableLines[0]) : null;
      const bodyLines = hasSeparator ? tableLines.slice(2) : tableLines;
      const body = bodyLines.filter((l) => !isSeparatorRow(l)).map(splitRow);
      const width = Math.max(header ? header.length : 0, ...body.map((r) => r.length));
      const pad = (r) => Array.from({ length: width }, (_, k) => r[k] ?? '');
      const rows = [];
      for (const r of body.map(pad)) {
        if (r.every((c) => !c.trim())) { blankRowsSkipped += 1; continue; }
        rows.push(r);
      }
      const isFieldValueHeader = header && header.length === 2 && /^field$/i.test(header[0]) && /^value$/i.test(header[1]);
      const headerIsData = header && header.length === 2 && !isFieldValueHeader
        && (/optional|conditional/i.test(pendingTitle || '') || /vault\s*:/i.test(header[1]) || isSecretName(header[0]));
      if (width === 2 && (isFieldValueHeader || headerIsData || !header)) {
        const all = [...(headerIsData ? [pad(header)] : []), ...rows];
        pushBlock({ type: 'fields', fields: all.map(([key, value]) => ({ key, value })) });
      } else {
        pushBlock({ type: 'table', columns: header ? pad(header) : Array.from({ length: width }, (_, k) => `Column ${k + 1}`), rows });
      }
      continue;
    }

    if (isListItem(line)) {
      // Nesting is kept: `levels[i]` is how deep item i sits.
      const items = [];
      const levels = [];
      const indentOf = (l) => l.match(/^[ \t]*/)[0].replace(/\t/g, '  ').length;
      const base = indentOf(line);
      // One level = the first nested item's extra indent (2 or 4 spaces), so 4-space lists nest right too.
      let unit = 0;
      while (i < lines.length && (isListItem(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        if (isListItem(lines[i])) {
          const t = listText(lines[i]);
          if (t) {
            items.push(t);
            const extra = Math.max(0, indentOf(lines[i]) - base);
            if (!unit && extra > 0) unit = Math.min(4, Math.max(2, extra));
            levels.push(Math.min(6, unit ? Math.round(extra / unit) : 0));
          } else blankRowsSkipped += 1;
        } else if (items.length) {
          items[items.length - 1] = `${items[items.length - 1]}\n${cleanText(lines[i])}`;
        }
        i += 1;
      }
      if (items.length) pushBlock({ type: 'list', items, ...(levels.some((l) => l > 0) ? { levels } : {}) });
      continue;
    }

    // A paragraph: consecutive plain lines.
    const para = [];
    while (i < lines.length && lines[i].trim() && !isHeading(lines[i]) && !isRule(lines[i]) && !/^\s*[>|]/.test(lines[i]) && !isListItem(lines[i]) && !boldTitle(lines[i])) {
      para.push(cleanText(lines[i]));
      i += 1;
    }
    if (para.length) pushBlock({ type: 'text', text: para.join('\n') });
    else i += 1;
  }
  flushPending();

  // Finish: ids, kinds, names, regions, secrets.
  const dropped = [];
  const usedSlugs = new Set();
  const norm = (s) => String(s ?? '').trim().toLowerCase();
  const extras = (Array.isArray(extraSecrets) ? extraSecrets : [])
    .filter((x) => x && String(x.field || '').trim())
    .map((x) => ({ siteSlug: x.siteSlug ? norm(x.siteSlug) : null, section: x.section ? norm(x.section) : null, field: norm(x.field) }));
  const extraApplied = new Map(); // index in extras -> count of names matched
  const fieldsBySite = [];
  const sites = rawSites.map((raw, index) => {
    const heading = clamp(raw.heading, 200);
    let name = heading;
    let region = null;
    const m = heading.match(/^(.*?),\s*([A-Za-z]{2,4})\s*$/);
    if (m) { name = m[1].trim(); region = m[2].toUpperCase(); }
    let slug = slugify(raw.heading);
    while (usedSlugs.has(slug)) slug = `${slug.slice(0, 110)}-${index + 1}`;
    usedSlugs.add(slug);
    const sectionsRaw = raw.sections
      .filter((s) => s.blocks.length || s.title)
      .map((s, k) => ({ id: `s${k + 1}`, title: s.title, number: s.number, heading: s.heading, kind: 'other', blocks: s.blocks }));
    for (const s of sectionsRaw) s.kind = kindOf(s);
    // Names an admin ticked "also treat as secret" for this import (site and section optional).
    const siteExtras = new Map(); // what they matched on THIS site (names and counts only)
    const extraSecret = (sectionTitle, fieldName, { count = true } = {}) => {
      const f = norm(fieldName);
      let hit = false;
      extras.forEach((x, k) => {
        if (x.field !== f) return;
        if (x.siteSlug && x.siteSlug !== slug) return;
        if (x.section && x.section !== norm(sectionTitle)) return;
        if (count) {
          extraApplied.set(k, (extraApplied.get(k) || 0) + 1);
          const key = `${sectionTitle}|${fieldName}`;
          siteExtras.set(key, { section: sectionTitle, field: fieldName, matched: (siteExtras.get(key)?.matched || 0) + 1 });
        }
        hit = true;
      });
      return hit;
    };
    const sections = redactSections(sectionsRaw, (d) => {
      const marked = (d.reason === 'secret field name' || d.reason === 'secret column name') && !isSecretName(d.field) && extraSecret(d.section, d.field, { count: false });
      dropped.push({ site: heading, ...d, ...(marked ? { reason: 'marked secret at import' } : {}) });
    }, extraSecret);
    if (!region) region = regionFromAddress(sections);
    const group = region ? (CANADA[region] ? 'canada' : 'international') : 'other';
    const info = raw.pageInfo || { owner: null, ownerText: null, lastVerified: null, nextReview: null, notes: [] };
    const notes = [];
    for (const note of info.notes || []) {
      if (findInlineSecret(note)) dropped.push({ site: heading, section: 'Page info', field: 'a page info line', reason: 'the line spelled out a secret' });
      else notes.push(note);
    }
    const pageInfo = { ...info, notes, ownerText: findInlineSecret(info.ownerText) ? null : info.ownerText };
    // The names on the sheet (field rows and table columns), for the "also treat as secret" checklist.
    fieldsBySite.push({
      slug,
      name: heading,
      sections: sections.map((s) => ({
        title: s.title,
        fields: [...new Set(s.blocks.flatMap((b) => (b.type === 'fields' ? b.fields.filter((f) => !f.redacted).map((f) => f.key) : b.type === 'table' ? b.columns : [])).filter((x) => String(x).trim()))],
      })).filter((s) => s.fields.length),
    });
    return {
      slug,
      name: clamp(name, 200),
      heading,
      region: region ? clamp(region, 40) : null,
      country: region ? clamp(CANADA[region] ? 'Canada' : region, 80) : null,
      group,
      sortOrder: index + 1,
      owner: findInlineSecret(info.owner) ? null : (info.owner ? clamp(info.owner, 200) : null),
      pageInfo,
      lastVerifiedAt: parseLooseDate(info.lastVerified),
      nextReviewAt: parseLooseDate(info.nextReview),
      sections,
      extraSecrets: [...siteExtras.values()],
    };
  });
  const extraSecretsReport = extras.map((x, k) => ({
    siteSlug: x.siteSlug, section: x.section, field: x.field, matched: extraApplied.get(k) || 0,
  }));

  const count = (site) => {
    let rows = 0;
    for (const s of site.sections) for (const b of s.blocks) {
      if (b.type === 'fields') rows += b.fields.length;
      else if (b.type === 'table') rows += b.rows.length;
      else if (b.type === 'list') rows += b.items.length;
      else rows += 1;
    }
    return rows;
  };
  const perSite = sites.map((s) => ({ slug: s.slug, name: s.heading, sections: s.sections.length, blocks: s.sections.reduce((n, x) => n + x.blocks.length, 0), rows: count(s) }));
  const counts = {
    contents: names.length,
    sites: sites.length,
    sections: perSite.reduce((n, s) => n + s.sections, 0),
    blocks: perSite.reduce((n, s) => n + s.blocks, 0),
    rows: perSite.reduce((n, s) => n + s.rows, 0),
    dropped: dropped.length,
    blankRowsSkipped,
    missingFromContents: names.filter((n) => !sites.some((s) => normalizeName(s.heading) === normalizeName(n))),
    headingWarnings: headingWarnings.map((w) => ({ heading: findInlineSecret(w.heading) ? 'a heading' : clamp(w.heading, 200), mergedInto: w.mergedInto })),
    perSite,
  };
  return { sites, dropped, counts, fieldsBySite, extraSecrets: extraSecretsReport, sourceHash: createHash('sha256').update(text).digest('hex') };
}

/** The distinct names of what was dropped (for the preview and the report). */
export function droppedFieldNames(dropped) {
  return [...new Set((dropped || []).map((d) => d.field))].sort();
}
