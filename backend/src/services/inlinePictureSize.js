/**
 * The size a mail's writer gave a picture (13 Dec 2026).
 *
 * A picture pasted into a mail we receive is kept on the ticket as a file and the body keeps
 * only "[Image: name]" (mailboxIngestService._inlineImages). The writer's display size went
 * with the <img> tag, so a reply's quoted history drew a high-resolution signature logo at its
 * natural width: a logo Outlook shows ~65 px tall came out 300+ px tall. This reads that size
 * from the tag before it is replaced, so it can be kept beside the entry
 * (raw_payload.inlineSizes) and used again when the picture is put back.
 *
 * Where the size comes from: the first of these that gives a width or a height, both values
 * from that one source (mixing sources distorts the picture: Outlook obeys the height attribute):
 *   1. the tag's inline style (width / height in px, pt, in, cm, mm, or unitless): CSS wins
 *      over the attributes in every renderer, and Outlook writes e.g.
 *      style="width:.6923in;height:.7708in";
 *   2. the width / height attributes (px or unitless; "100%" and other relative values ignored);
 *   3. the Word VML shape drawn for the same picture (<v:shape style='width:49.5pt;…'>), found
 *      by the tag's v:shapes="<id>" or by the shape's <v:imagedata src="cid:…">.
 * A dimension the source leaves out (height:auto) is worked out from the picture's own shape
 * when it is drawn (replyEmailPictures.pictureTag). Inches, points and centimetres are
 * converted at 96 dpi. A dimension outside 1-4000 px is ignored. Never throws.
 */

const PX_PER = { px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4 };
const MAX_PX = 4000;

/** A CSS / attribute length in CSS pixels, or null ("auto", "%", "em", junk). */
export function parseLength(value) {
  const m = /^\s*(\d*\.?\d+)\s*(px|pt|pc|in|cm|mm)?\s*(?:!important)?\s*$/i.exec(String(value ?? ''));
  if (!m) return null;
  const px = Number(m[1]) * PX_PER[(m[2] || 'px').toLowerCase()];
  if (!Number.isFinite(px) || px < 1 || px > MAX_PX) return null;
  return Math.round(px);
}

/**
 * The attributes of one tag, lower-cased names, first occurrence wins. Read left to right, so a
 * quoted value (alt="logo width=900") is never mistaken for an attribute.
 */
export function tagAttributes(tag) {
  const out = new Map();
  const source = String(tag || '').replace(/^<\s*[^\s>/]+/, '').replace(/\/?>\s*$/, '');
  const re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while ((m = re.exec(source))) {
    const name = m[1].toLowerCase();
    if (!out.has(name)) out.set(name, m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

/** width / height from a style string ("width:.69in;height:74px"). Either may be null. */
export function sizeFromStyle(style) {
  const out = { w: null, h: null };
  for (const part of String(style || '').split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const prop = part.slice(0, i).trim().toLowerCase();
    if (prop === 'width' && out.w === null) out.w = parseLength(part.slice(i + 1));
    else if (prop === 'height' && out.h === null) out.h = parseLength(part.slice(i + 1));
  }
  return out;
}

const hasSize = (s) => Boolean(s) && (s.w !== null || s.h !== null);

/**
 * The Word VML shapes of a mail body: shape id -> size, and cid -> size (by the shape's
 * <v:imagedata src="cid:…">); the first shape wins for a repeated id or cid. One forward scan
 * that stops at the first shape with no closing tag, so a broken body costs linear time.
 */
export function vmlShapeSizes(html) {
  const byId = new Map();
  const byCid = new Map();
  const source = String(html || '');
  const lower = source.toLowerCase();
  let pos = 0;
  for (;;) {
    const start = lower.indexOf('<v:shape', pos);
    if (start < 0) break;
    const next = lower.charAt(start + 8);
    if (!/[\s>/]/.test(next)) { pos = start + 8; continue; } // <v:shapetype …>
    const openEnd = lower.indexOf('>', start);
    if (openEnd < 0) break;
    const close = lower.indexOf('</v:shape>', openEnd);
    if (close < 0) break;
    const attrs = tagAttributes(source.slice(start, openEnd + 1));
    const size = sizeFromStyle(attrs.get('style'));
    if (hasSize(size)) {
      const id = String(attrs.get('id') || '').trim().toLowerCase();
      if (id && !byId.has(id)) byId.set(id, size);
      const cid = /<v:imagedata\b[^>]*\bsrc\s*=\s*["']\s*cid:([^"']+)["']/i.exec(source.slice(openEnd + 1, close));
      const key = cid ? cid[1].trim().toLowerCase() : '';
      if (key && !byCid.has(key)) byCid.set(key, size);
    }
    pos = close + 10;
  }
  return { byId, byCid };
}

/**
 * The display size an <img> tag asks for: { w, h } with either possibly null, or null when it
 * gives none. `vml` is vmlShapeSizes(body); `cid` the tag's content id.
 */
export function displaySizeOf(tag, { vml = null, cid = null } = {}) {
  const attrs = tagAttributes(tag);
  const style = sizeFromStyle(attrs.get('style'));
  if (hasSize(style)) return style;
  const fromAttrs = { w: parseLength(attrs.get('width')), h: parseLength(attrs.get('height')) };
  if (hasSize(fromAttrs)) return fromAttrs;
  if (vml) {
    const shapeId = String(attrs.get('v:shapes') || '').split(/[\s,]+/)[0].trim().toLowerCase();
    const shape = (shapeId && vml.byId.get(shapeId)) || (cid && vml.byCid.get(String(cid).trim().toLowerCase())) || null;
    if (hasSize(shape)) return { w: shape.w, h: shape.h };
  }
  return null;
}

/** The recorded size for a marker name in an entry's raw_payload.inlineSizes, or null. */
export function recordedSize(sizes, name) {
  if (!sizes || typeof sizes !== 'object') return null;
  const s = sizes[String(name || '').trim().toLowerCase()];
  if (!s || typeof s !== 'object') return null;
  const w = Number.isFinite(Number(s.w)) && Number(s.w) > 0 ? Math.round(Number(s.w)) : null;
  const h = Number.isFinite(Number(s.h)) && Number(s.h) > 0 ? Math.round(Number(s.h)) : null;
  return w === null && h === null ? null : { w, h };
}

export default { parseLength, tagAttributes, sizeFromStyle, vmlShapeSizes, displaySizeOf, recordedSize };
