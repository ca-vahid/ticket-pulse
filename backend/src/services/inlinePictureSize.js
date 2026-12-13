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
 * Where the size comes from, per dimension (the first that gives one wins):
 *   1. the tag's inline style (width / height in px, pt, in, cm, mm, or unitless): CSS wins
 *      over the attributes in every renderer, and Outlook writes e.g.
 *      style="width:.6923in;height:.7708in";
 *   2. the width / height attributes (px or unitless; "100%" and other relative values ignored);
 *   3. the Word VML shape drawn for the same picture (<v:shape style='width:49.5pt;…'>), found
 *      by the tag's v:shapes="<id>" or by the shape's <v:imagedata src="cid:…">.
 * Inches, points and centimetres are converted at 96 dpi. A dimension outside 1-4000 px is
 * ignored. Never throws.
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

const attr = (tag, name) => {
  const m = new RegExp(String.raw`[\s"']${name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))`, 'i').exec(String(tag || ''));
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
};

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

/**
 * The Word VML shapes of a mail body: shape id -> size, and cid -> size (by the shape's
 * <v:imagedata src="cid:…">). Built once per body.
 */
export function vmlShapeSizes(html) {
  const byId = new Map();
  const byCid = new Map();
  const source = String(html || '');
  if (!/<v:shape\b/i.test(source)) return { byId, byCid };
  const re = /<v:shape\b([^>]*)>([\s\S]*?)<\/v:shape>/gi;
  let m;
  while ((m = re.exec(source))) {
    const size = sizeFromStyle(attr(` ${m[1]}`, 'style'));
    if (size.w === null && size.h === null) continue;
    const id = attr(` ${m[1]}`, 'id');
    if (id) byId.set(id.trim().toLowerCase(), size);
    const cid = /<v:imagedata\b[^>]*\bsrc\s*=\s*["']\s*cid:([^"']+)["']/i.exec(m[2]);
    if (cid) byCid.set(cid[1].trim().toLowerCase(), size);
  }
  return { byId, byCid };
}

/**
 * The display size an <img> tag asks for: { w, h } with either possibly null, or null when it
 * gives none. `vml` is vmlShapeSizes(body); `cid` the tag's content id.
 */
export function displaySizeOf(tag, { vml = null, cid = null } = {}) {
  const style = sizeFromStyle(attr(tag, 'style'));
  const attrs = { w: parseLength(attr(tag, 'width')), h: parseLength(attr(tag, 'height')) };
  let shape = { w: null, h: null };
  if (vml) {
    const shapeId = String(attr(tag, 'v:shapes') || '').split(/[\s,]+/)[0].trim().toLowerCase();
    shape = (shapeId && vml.byId.get(shapeId)) || (cid && vml.byCid.get(String(cid).trim().toLowerCase())) || shape;
  }
  const w = style.w ?? attrs.w ?? shape.w ?? null;
  const h = style.h ?? attrs.h ?? shape.h ?? null;
  return w === null && h === null ? null : { w, h };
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

export default { parseLength, sizeFromStyle, vmlShapeSizes, displaySizeOf, recordedSize };
