import { createHash } from 'node:crypto';
import { isSecretName, redactSections } from './ispSecrets.js';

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

export const normalizeName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120) || 'site';
}

/** A markdown cell or line as plain verbatim text. */
export function cleanText(s) {
  return String(s ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\\\|/g, '|')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/&nbsp;/gi, ' ')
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

function parsePageInfo(text) {
  const plain = String(text || '').replace(/[*_]/g, '').replace(/\s+/g, ' ').trim();
  const grab = (label) => {
    const m = plain.match(new RegExp(`${label}:\\s*(.*?)\\s*(?:·|$)`, 'i'));
    return m ? m[1].trim() : null;
  };
  const ownerRaw = grab('Owner');
  const owner = ownerRaw ? ownerRaw.replace(/^<\s*|\s*>$/g, '').trim() : null;
  return {
    owner: owner && !/^name$/i.test(owner) ? owner : null,
    ownerText: ownerRaw,
    lastVerified: grab('Last verified'),
    nextReview: grab('Next review'),
  };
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
export function parseIspExport(input) {
  const text = String(input ?? '').replace(/\r\n?/g, '\n');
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
  const isSiteStart = (i) => {
    const h = headingOf(lines[i]);
    if (!h || /^contents$/i.test(h.text)) return false;
    if (nameSet.size) return nameSet.has(normalizeName(h.text));
    if (h.level > 2 || NUMBERED_RE.test(h.text)) return false;
    let j = i + 1;
    while (j < lines.length && (!lines[j].trim() || isRule(lines[j]))) j += 1;
    return /^>/.test(lines[j] || '') && /page info/i.test(`${lines[j]} ${nextMeaningful(j + 1)}`);
  };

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
      if (/page info/i.test(joined) && /owner\s*:?/i.test(joined.replace(/[*_]/g, ''))) {
        site.pageInfo = parsePageInfo(quote.filter((q) => !/page info/i.test(q)).join(' '));
      } else if (/no secrets on this page/i.test(joined)) {
        // The sheet's own reminder; the tab shows its own.
      } else {
        const note = cleanText(quote.join('\n').replace(/[*_]{1,2}([^*_]+)[*_]{1,2}/g, '$1'));
        if (note) pushBlock({ type: 'note', text: note });
      }
      continue;
    }

    if (isHeading(line)) {
      const h = headingOf(line);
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
      const items = [];
      while (i < lines.length && (isListItem(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        if (isListItem(lines[i])) {
          const t = listText(lines[i]);
          if (t) items.push(t); else blankRowsSkipped += 1;
        } else {
          items[items.length - 1] = `${items[items.length - 1]}\n${cleanText(lines[i])}`;
        }
        i += 1;
      }
      if (items.length) pushBlock({ type: 'list', items });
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
  const sites = rawSites.map((raw, index) => {
    let name = raw.heading;
    let region = null;
    const m = raw.heading.match(/^(.*?),\s*([A-Za-z]{2,4})\s*$/);
    if (m) { name = m[1].trim(); region = m[2].toUpperCase(); }
    const sectionsRaw = raw.sections
      .filter((s) => s.blocks.length || s.title)
      .map((s, k) => ({ id: `s${k + 1}`, title: s.title, number: s.number, heading: s.heading, kind: 'other', blocks: s.blocks }));
    for (const s of sectionsRaw) s.kind = kindOf(s);
    const sections = redactSections(sectionsRaw, (d) => dropped.push({ site: raw.heading, ...d }));
    if (!region) region = regionFromAddress(sections);
    const group = region ? (CANADA[region] ? 'canada' : 'international') : 'other';
    let slug = slugify(raw.heading);
    while (usedSlugs.has(slug)) slug = `${slug}-${index + 1}`;
    usedSlugs.add(slug);
    const info = raw.pageInfo || { owner: null, ownerText: null, lastVerified: null, nextReview: null };
    return {
      slug,
      name,
      heading: raw.heading,
      region,
      country: region ? (CANADA[region] ? 'Canada' : region) : null,
      group,
      sortOrder: index + 1,
      owner: info.owner,
      pageInfo: info,
      lastVerifiedAt: parseLooseDate(info.lastVerified),
      nextReviewAt: parseLooseDate(info.nextReview),
      sections,
    };
  });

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
    perSite,
  };
  return { sites, dropped, counts, sourceHash: createHash('sha256').update(text).digest('hex') };
}

/** The distinct names of what was dropped (for the preview and the report). */
export function droppedFieldNames(dropped) {
  return [...new Set((dropped || []).map((d) => d.field))].sort();
}
