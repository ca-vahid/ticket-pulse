import prisma from './prisma.js';
import logger from '../utils/logger.js';
import attachmentService from './attachmentService.js';
import { noteImageNames, replaceImageMarkers, imagePixelSize } from './approvalNoteImages.js';
import { recordedSize } from './inlinePictureSize.js';
import { inlinePhotoAttachment } from './userPhotoService.js';

/**
 * Pictures inside reply e-mails (23 Oct 2026). A picture pasted into the reply box, or into a
 * mail we received, is kept on the ticket as a file, and the body keeps only "[Image: name]".
 * The ticket page puts the picture back; the e-mail to the requester showed the bare text — a
 * signature logo in the quoted history, a screenshot in the agent's own answer. Here each marker
 * becomes the picture itself, carried inside the message (cid:), so Outlook shows it without a
 * "download pictures" bar. The quoted history's avatars use the person's Entra photo the same way.
 *
 * One budget per e-mail: when it runs out, the rest stay out (and the reply's own files still
 * go as ordinary attachments). Never throws: a picture that cannot be had costs the picture only.
 *
 * 13 Dec 2026 (a requester's signature logo drawn 300+ px tall, her 2.4 MB screenshot left as
 * "[Image: picture-1-…png]"):
 *  - size: a picture is drawn at the size its writer gave it, recorded at intake
 *    (raw_payload.inlineSizes, see inlinePictureSize.js) and passed here as `sizes`. An entry
 *    that has inlineSizes (even {}) went through that intake: a picture with no size there had
 *    none in the mail and keeps its natural width. Only an older entry (no inlineSizes at all)
 *    gets the fallback: a small, near-square received picture in the signature block is capped
 *    at SIGNATURE_MAX_WIDTH (signatureCap). Outlook ignores max-width, so the width attribute
 *    carries the size, and the height attribute keeps the picture's own shape.
 *  - weight: a picture over MAX_PICTURE_BYTES, or over what the e-mail has left, is resized and
 *    re-encoded with sharp (loaded lazily; a missing native binary only costs the resizing).
 *    Anyone who can e-mail the helpdesk can put a picture here, so sharp only reads JPEG, PNG,
 *    WebP and GIF (sniffed from the bytes, never SVG / TIFF / HEIF), up to SHRINK_MAX_PIXELS,
 *    two at a time process-wide, each stopped after 8 s.
 *  - a picture that still cannot go in says so in a small italic line instead of showing the
 *    internal file name to the requester; the plain-text part says "[picture]".
 */
export const INLINE_BUDGET_BYTES = Math.floor(2.5 * 1024 * 1024);
export const MAX_PICTURE_BYTES = Math.floor(1.5 * 1024 * 1024);
export const MAX_PICTURES = 12;
export const MAX_FACES = 8;
export const FACE_SIZE = '96x96';
const FACE_TIMEOUT_MS = 4000;

/** Resizing limits. */
export const SHRINK_MAX_WIDTH = 1200;
export const SHRINK_MAX_SOURCE_BYTES = 25 * 1024 * 1024;
export const SHRINK_MAX_PIXELS = 40e6;
const SHRINK_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif']);
const SHRINK_TIMEOUT_SECONDS = 8;
const SHRINK_CONCURRENCY = 2;
const SHRINK_MIN_ROOM = 8 * 1024;
const SHRINK_CACHE_ENTRIES = 16;
const SHRINK_CACHE_BYTES = 12 * 1024 * 1024;

/** The fallback for received pictures on entries from before the sizes were kept (see signatureCap). */
export const SIGNATURE_MAX_WIDTH = 160;
const LOGO_MAX_BYTES = 64 * 1024;
const SIGNATURE_LINES_AFTER_SIGN_OFF = 8;
const SIGNATURE_TEXT_AFTER_MAX = 500;
/** A recorded width / height pair this far from the picture's own shape keeps the width only. */
const RATIO_TOLERANCE = 0.05;

const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clean = (name) => String(name || '').replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').trim().toLowerCase();
const MARKER_RE = /\[Image:(?:\s|&nbsp;|&#160;)*([^\]<]+?)\]/gi;

/**
 * What the requester reads where a picture could not be carried: 'large' when the picture
 * itself is too big, anything else (the e-mail's room or picture count used up, the file not
 * readable) without "too large".
 */
export function notIncludedHtml(reason) {
  return '<span style="font-size:12px;font-style:italic;color:#64748b;">'
    + `(picture not included &mdash; ${reason === 'large' ? 'too large; ' : ''}it is on the ticket)</span>`;
}

/** The plain-text part: each "[Image: internal-name]" becomes "[picture]". */
export function plainTextPictures(text) {
  return String(text ?? '').replace(MARKER_RE, '[picture]');
}

/**
 * A fresh budget for one e-mail. `inline` collects the attachments to send; `reused` maps the
 * reply's own file ids to their cid. `publicOnly` (mail to a requester or anyone outside, QA
 * 12-14 review): pictures kept with an internal note are never looked up for it.
 */
export function createInlineBudget({ publicOnly = false } = {}) {
  return { used: 0, pictures: 0, seq: 0, inline: [], reused: new Map(), faces: new Map(), files: null, publicOnly: Boolean(publicOnly) };
}

const room = (budget) => Math.min(MAX_PICTURE_BYTES, INLINE_BUDGET_BYTES - budget.used);

function take(budget, bytes) {
  if (budget.pictures >= MAX_PICTURES || bytes > MAX_PICTURE_BYTES || budget.used + bytes > INLINE_BUDGET_BYTES) return false;
  budget.used += bytes;
  budget.pictures += 1;
  return true;
}

// ── sharp, loaded on first use ──────────────────────────────────────────────
// A native module: if its binary is missing on a host, the app must still start and the e-mail
// still go (with the big picture left out). The failure is logged once.
const importSharp = () => import('sharp');
let sharpImporter = importSharp;
let sharpLoad = null;

export function loadSharp() {
  if (!sharpLoad) {
    sharpLoad = Promise.resolve()
      .then(() => sharpImporter())
      .then((mod) => {
        const sharp = mod?.default || mod || null;
        if (sharp) {
          // No libvips operation cache (memory) and two threads per picture.
          try { sharp.cache?.(false); sharp.concurrency?.(SHRINK_CONCURRENCY); } catch { /* defaults are fine */ }
          // Once per process: proves in the logs that the prebuilt binary loaded on this host.
          logger.info(`Image resizing ready (sharp ${sharp.versions?.sharp || '?'}, libvips ${sharp.versions?.vips || '?'}, ${process.platform}-${process.arch})`);
        }
        return sharp;
      })
      .catch((err) => {
        logger.warn(`Reply pictures: resizing is unavailable (sharp did not load: ${err.message}); large pictures stay on the ticket only`);
        return null;
      });
  }
  return sharpLoad;
}

// At most SHRINK_CONCURRENCY resizes at a time across the process; the rest wait their turn.
let running = 0;
const waiting = [];
async function withResizeSlot(fn) {
  if (running >= SHRINK_CONCURRENCY) await new Promise((resolve) => { waiting.push(resolve); });
  running += 1;
  try {
    return await fn();
  } finally {
    running -= 1;
    const next = waiting.shift();
    if (next) next();
  }
}

// Resized pictures, by (file, target width): a reply and its copies to agents resize once.
const shrinkCache = new Map();
let shrinkCacheBytes = 0;
function cacheGet(key) {
  if (!key || !shrinkCache.has(key)) return null;
  const hit = shrinkCache.get(key);
  shrinkCache.delete(key);
  shrinkCache.set(key, hit);
  return hit;
}
function cachePut(key, value) {
  if (!key || value.buffer.length > SHRINK_CACHE_BYTES / 2) return;
  if (shrinkCache.has(key)) { shrinkCacheBytes -= shrinkCache.get(key).buffer.length; shrinkCache.delete(key); }
  shrinkCache.set(key, value);
  shrinkCacheBytes += value.buffer.length;
  while (shrinkCache.size > SHRINK_CACHE_ENTRIES || shrinkCacheBytes > SHRINK_CACHE_BYTES) {
    const [oldest, old] = shrinkCache.entries().next().value;
    shrinkCache.delete(oldest);
    shrinkCacheBytes -= old.buffer.length;
  }
}

/** Test seam: replace how sharp is loaded (null restores the real import); empties the cache. */
export function _setSharpImporter(fn) {
  sharpImporter = fn || importSharp;
  sharpLoad = null;
  shrinkCache.clear();
  shrinkCacheBytes = 0;
}

/**
 * The picture made small enough for `maxBytes`: at most SHRINK_MAX_WIDTH wide (or twice the
 * width it is drawn at, for sharp screens), JPEG q80 when it has no transparency, palette PNG
 * when it does; one smaller try (800 px, q70) after that. Null when sharp is unavailable, the
 * picture is not a JPEG / PNG / WebP / GIF or has too many pixels, it cannot be read in time,
 * or it still does not fit. `cacheKey` (e.g. the file id) lets a second e-mail reuse the result.
 */
export async function shrinkPicture(buffer, { maxBytes, displayWidth = null, cacheKey = null } = {}) {
  if (!buffer?.length || !(maxBytes > 0)) return null;
  const sharp = await loadSharp();
  if (!sharp) return null;
  const first = Math.max(1, Math.min(SHRINK_MAX_WIDTH, displayWidth ? Math.round(displayWidth * 2) : SHRINK_MAX_WIDTH));
  const key = cacheKey ? `${cacheKey}:${first}` : null;
  const cached = cacheGet(key);
  if (cached && cached.buffer.length <= maxBytes) return cached;
  const options = { limitInputPixels: SHRINK_MAX_PIXELS, failOn: 'truncated' };
  try {
    return await withResizeSlot(async () => {
      const meta = await sharp(buffer, options).metadata();
      const pixels = (meta.width || 0) * (meta.height || 0);
      if (!SHRINK_FORMATS.has(meta.format) || !pixels || pixels > SHRINK_MAX_PIXELS) {
        logger.debug(`Reply pictures: resize refused (${meta.format || 'unknown'} ${meta.width || '?'}x${meta.height || '?'})`);
        return null;
      }
      const alpha = Boolean(meta.hasAlpha);
      const steps = [[first, 80], [Math.min(first, 800), 70]];
      for (const [width, quality] of steps) {
        const resized = sharp(buffer, options).timeout({ seconds: SHRINK_TIMEOUT_SECONDS }).rotate().resize({ width, withoutEnlargement: true });
        const out = alpha
          ? await resized.png({ palette: true, quality, compressionLevel: 9, effort: 4 }).toBuffer()
          : await resized.jpeg({ quality, mozjpeg: true }).toBuffer();
        if (out.length <= maxBytes) {
          const result = { buffer: out, contentType: alpha ? 'image/png' : 'image/jpeg', ext: alpha ? 'png' : 'jpg' };
          cachePut(key, result);
          return result;
        }
      }
      return null;
    });
  } catch (err) {
    logger.debug(`Reply pictures: resize failed (${err.message})`);
    return null;
  }
}

const renamed = (name, ext) => `${String(name || 'picture').replace(/\.[A-Za-z0-9]{1,5}$/, '')}.${ext}`;

/** The ticket's image files, read once per e-mail. */
async function ticketImageFiles(budget, ticketId) {
  if (budget.files) return budget.files;
  budget.files = [];
  if (!ticketId || !prisma.ticketAttachment?.findMany) return budget.files;
  try {
    budget.files = await prisma.ticketAttachment.findMany({
      where: { ticketId, contentType: { startsWith: 'image/', mode: 'insensitive' } },
      orderBy: { id: 'asc' },
      take: 300,
      select: { id: true, fileName: true, contentType: true, sizeBytes: true, blobName: true, source: true, threadEntryId: true, createdAt: true },
    }) || [];
  } catch (err) {
    logger.debug(`Reply pictures: files of ticket ${ticketId} unavailable (${err.message})`);
  }
  if (budget.publicOnly && budget.files.length) budget.files = await publicFilesOnly(budget.files, ticketId);
  return budget.files;
}

/**
 * The files that do not belong to an internal note. When which entries are private cannot be
 * read, only the files kept with no message (the opening e-mail's) are used: a requester never
 * gets a picture from a note by accident.
 */
async function publicFilesOnly(files, ticketId) {
  const withEntry = [...new Set(files.map((f) => f.threadEntryId).filter((id) => id !== null && id !== undefined))];
  if (!withEntry.length) return files;
  try {
    if (!prisma.ticketThreadEntry?.findMany) throw new Error('thread entries unavailable');
    const rows = await prisma.ticketThreadEntry.findMany({
      where: { ticketId, id: { in: withEntry }, isPrivate: false },
      select: { id: true },
    }) || [];
    const open = new Set(rows.map((r) => r.id));
    return files.filter((f) => f.threadEntryId === null || f.threadEntryId === undefined || open.has(f.threadEntryId));
  } catch (err) {
    logger.debug(`Reply pictures: private entries of ticket ${ticketId} unknown (${err.message}); message files left out`);
    return files.filter((f) => f.threadEntryId === null || f.threadEntryId === undefined);
  }
}

/**
 * The file a message's "[Image: name]" means. "pasted-image-1.png" comes back in every reply, so
 * the file kept with that message wins; then the newest copy stored by the time it was written.
 */
export function pickPicture(files, name, { entryId = null, at = null } = {}) {
  const same = (files || []).filter((f) => clean(f.fileName) === name);
  if (!same.length) return null;
  if (entryId !== null && entryId !== undefined) {
    const own = same.filter((f) => f.threadEntryId === entryId);
    if (own.length) return own[own.length - 1];
  }
  const limit = at ? new Date(at).getTime() + 2 * 60 * 1000 : Infinity;
  const before = same.filter((f) => !f.createdAt || new Date(f.createdAt).getTime() <= limit);
  return before.length ? before[before.length - 1] : null;
}

// ── The fallback for older entries ──────────────────────────────────────────
const SIGN_OFF_RE = /^(?:-{2,}|_{3,}|(?:(?:kind|best|warm|warmest|many|with)\s+)?(?:regards|thanks|thank you|thanks again|cheers|sincerely|best|best wishes|respectfully|yours truly|all the best|take care|talk soon)(?:\s+(?:so much|again|everyone|all))?)[\s,.!]*$/i;

function textLines(html) {
  return String(html || '')
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/(?:p|div|li|tr|h[1-6]|table)>/gi, '\n')
    .replace(MARKER_RE, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * True when the marker at `index` sits in the message's signature block: a sign-off line of its
 * own ("Thanks,", "Kind regards", "--") comes before it, followed by 1 to
 * SIGNATURE_LINES_AFTER_SIGN_OFF short lines (the name, title, phone) and then the picture, with
 * little text after it. "Thanks" straight above a screenshot is not a signature.
 */
export function inSignatureBlock(html, index) {
  if (!(index >= 0)) return false;
  const before = textLines(String(html || '').slice(0, index));
  let signOff = -1;
  for (let i = before.length - 2; i >= 0 && i >= before.length - 1 - SIGNATURE_LINES_AFTER_SIGN_OFF; i -= 1) {
    if (SIGN_OFF_RE.test(before[i])) { signOff = i; break; }
  }
  if (signOff < 0) return false;
  if (before.slice(signOff + 1).some((line) => line.length > 80)) return false;
  const afterText = textLines(String(html || '').slice(index)).join(' ');
  return afterText.length <= SIGNATURE_TEXT_AFTER_MAX;
}

/**
 * The width cap for a received picture on an entry from before the sizes were kept, or null.
 * A picture from an e-mail (source 'email') is a signature logo, capped at SIGNATURE_MAX_WIDTH,
 * only when BOTH hold: it is under 64 KB and near-square (width / height 0.75-1.33), and it sits
 * in the signature block (inSignatureBlock). Anything else keeps its natural width.
 */
export function signatureCap({ source = null, bytes = 0, natural = null, html = '', index = -1 } = {}) {
  if (source !== 'email') return null;
  const w = natural?.w || null;
  const h = natural?.h || null;
  if (!w || !h || w <= SIGNATURE_MAX_WIDTH) return null;
  const aspect = w / h;
  if (!(bytes > 0 && bytes < LOGO_MAX_BYTES && aspect >= 0.75 && aspect <= 1.33)) return null;
  return inSignatureBlock(html, index) ? SIGNATURE_MAX_WIDTH : null;
}

/**
 * The <img> for a picture. `display` ({ w, h }, CSS px) is the size its writer gave it; without
 * one, its natural width capped at `maxWidth` (and at `cap` when given). Outlook ignores
 * max-width and obeys the height attribute, so the width carries the size and the height always
 * follows the picture's own shape: a missing one is worked out from it, and a recorded pair that
 * disagrees with it by more than 5% keeps the width.
 */
export function pictureTag(cid, alt, buffer, maxWidth, { display = null, cap = null } = {}) {
  const natural = imagePixelSize(buffer);
  const ratio = natural.w && natural.h ? natural.h / natural.w : null;
  let width = null;
  let height = null;
  if (display && (display.w || display.h)) {
    width = display.w || (display.h && ratio ? Math.round(display.h / ratio) : null);
    height = display.h || null;
    if (width && ratio) {
      const derived = width * ratio;
      if (!height || Math.abs(height - derived) / derived > RATIO_TOLERANCE) height = Math.max(1, Math.round(derived));
    }
    if (width && width > maxWidth) {
      if (height) height = Math.max(1, Math.round((height * maxWidth) / width));
      width = maxWidth;
    }
  } else if (natural.w) {
    width = Math.min(natural.w, maxWidth, cap || Infinity);
    if (cap && width < natural.w && ratio) height = Math.max(1, Math.round(width * ratio));
  }
  return `<img src="cid:${cid}" alt="${escapeHtml(alt)}"${width ? ` width="${width}"` : ''}${width && height ? ` height="${height}"` : ''}`
    + ' style="display:block;max-width:100%;height:auto;margin:6px 0;border:0;">';
}

/** Where each marker name first appears in the html. */
function markerPositions(html) {
  const out = new Map();
  for (const m of String(html || '').matchAll(MARKER_RE)) {
    const name = clean(m[1]);
    if (name && !out.has(name)) out.set(name, m.index);
  }
  return out;
}

/**
 * The bytes to embed for a picture: as they are when they fit, otherwise resized. `{ fail }`
 * when it cannot go in: 'large' (the picture itself is over MAX_PICTURE_BYTES and could not be
 * made smaller) or 'room' (the e-mail's room or picture count is used up).
 */
async function fitted(budget, buffer, displayWidth, cacheKey) {
  if (budget.pictures >= MAX_PICTURES) return { fail: 'room' };
  const left = room(budget);
  if (buffer.length <= left) return { buffer, shrunk: null };
  const reason = buffer.length > MAX_PICTURE_BYTES ? 'large' : 'room';
  if (left < SHRINK_MIN_ROOM) return { fail: reason };
  const small = await shrinkPicture(buffer, { maxBytes: left, displayWidth, cacheKey });
  return small ? { buffer: small.buffer, shrunk: small } : { fail: reason };
}

/**
 * `html` with each "[Image: name]" it can afford replaced by the picture. `own` is the reply's
 * own files ({ attachment, buffer }): those are already going out as attachments, so they are
 * marked inline (budget.reused) instead of being sent twice — or, when they had to be resized,
 * the smaller copy goes inline and the file is not attached as well (ownFilePart, QA 12-14 #1).
 * `sizes` is the message's
 * raw_payload.inlineSizes ({ "<name>": { w, h } }); an object, even empty, means the entry was
 * recorded and no size is guessed. `ownOnly`: no lookup among the ticket's other pictures.
 */
export async function inlinePictures(html, {
  budget, ticketId, entryId = null, at = null, own = [], ownOnly = false, maxWidth = 600, sizes = null,
} = {}) {
  const source = String(html || '');
  if (!budget || !/\[Image:/i.test(source)) return source;
  const recorded = Boolean(sizes) && typeof sizes === 'object';
  const names = noteImageNames(source);
  const positions = markerPositions(source);
  const chosen = new Map();
  for (const name of names) {
    try {
      const display = recordedSize(sizes, name);
      const mine = own.find((f) => clean(f?.attachment?.fileName) === name && f.buffer);
      if (mine) {
        const known = budget.reused.get(mine.attachment.id);
        if (known) { chosen.set(name, pictureTag(known, mine.attachment.fileName, mine.buffer, maxWidth, { display })); continue; }
        const resizedBefore = budget.inline.find((a) => a.ownId === mine.attachment.id);
        if (resizedBefore) { chosen.set(name, pictureTag(resizedBefore.contentId, mine.attachment.fileName, resizedBefore.buffer, maxWidth, { display })); continue; }
        if (mine.buffer.length > SHRINK_MAX_SOURCE_BYTES) { chosen.set(name, notIncludedHtml('large')); continue; }
        const fit = await fitted(budget, mine.buffer, display?.w || null, mine.attachment.id ? `own-${mine.attachment.id}` : null);
        if (fit.fail || !take(budget, fit.buffer.length)) { chosen.set(name, notIncludedHtml(fit.fail || 'room')); continue; }
        budget.seq += 1;
        const cid = `tp-pic-${budget.seq}`;
        if (fit.shrunk) {
          budget.inline.push({
            ownId: mine.attachment.id,
            buffer: fit.buffer,
            name: renamed(mine.attachment.fileName, fit.shrunk.ext),
            contentType: fit.shrunk.contentType,
            contentBytes: fit.buffer.toString('base64'),
            contentId: cid,
          });
        } else {
          budget.reused.set(mine.attachment.id, cid);
        }
        chosen.set(name, pictureTag(cid, mine.attachment.fileName, fit.buffer, maxWidth, { display }));
        continue;
      }
      // The reply's own text (QA 12-14 review): only its own files. A marker with no file of its
      // own stays as text; the newest same-named picture on the ticket was often another one.
      if (ownOnly) continue;
      const file = pickPicture(await ticketImageFiles(budget, ticketId), name, { entryId, at });
      if (!file) continue;
      const already = budget.inline.find((a) => a.fileId === file.id);
      if (already) { chosen.set(name, pictureTag(already.contentId, file.fileName, already.buffer, maxWidth, { display, cap: already.cap })); continue; }
      if (budget.pictures >= MAX_PICTURES) { chosen.set(name, notIncludedHtml('room')); continue; }
      if (file.sizeBytes && file.sizeBytes > SHRINK_MAX_SOURCE_BYTES) { chosen.set(name, notIncludedHtml('large')); continue; }
      const original = await attachmentService.bufferFor(file);
      if (!original || !original.length) { chosen.set(name, notIncludedHtml('room')); continue; }
      if (original.length > SHRINK_MAX_SOURCE_BYTES) { chosen.set(name, notIncludedHtml('large')); continue; }
      const cap = display || recorded ? null : signatureCap({
        source: file.source, bytes: original.length, natural: imagePixelSize(original), html: source, index: positions.get(name) ?? -1,
      });
      const fit = await fitted(budget, original, display?.w || cap || null, `file-${file.id}`);
      if (fit.fail || !take(budget, fit.buffer.length)) { chosen.set(name, notIncludedHtml(fit.fail || 'room')); continue; }
      budget.seq += 1;
      const cid = `tp-pic-${budget.seq}`;
      budget.inline.push({
        fileId: file.id,
        buffer: fit.buffer,
        cap,
        name: fit.shrunk ? renamed(file.fileName, fit.shrunk.ext) : file.fileName,
        contentType: fit.shrunk ? fit.shrunk.contentType : (file.contentType || 'image/png'),
        contentBytes: fit.buffer.toString('base64'),
        contentId: cid,
      });
      chosen.set(name, pictureTag(cid, file.fileName, fit.buffer, maxWidth, { display, cap }));
    } catch (err) {
      logger.debug(`Reply pictures: "${name}" left as text (${err.message})`);
    }
  }
  if (!chosen.size) return source;
  return replaceImageMarkers(source, (name) => chosen.get(name) ?? null);
}

/** The cid of the person's Entra photo, added to the budget once per address; null without one. */
export async function faceFor(budget, email) {
  const address = String(email || '').trim().toLowerCase();
  if (!budget || !address.includes('@')) return null;
  if (budget.faces.has(address)) return budget.faces.get(address);
  budget.faces.set(address, null);
  if (budget.faces.size > MAX_FACES) return null;
  try {
    const cid = `tp-face-${budget.faces.size}`;
    const photo = await Promise.race([
      inlinePhotoAttachment(address, cid, { size: FACE_SIZE }),
      new Promise((resolve) => { setTimeout(() => resolve(null), FACE_TIMEOUT_MS).unref?.(); }),
    ]);
    if (!photo?.contentBytes) return null;
    const bytes = Math.ceil(photo.contentBytes.length * 0.75);
    if (budget.used + bytes > INLINE_BUDGET_BYTES) return null;
    budget.used += bytes;
    budget.inline.push({ name: photo.name, contentType: photo.contentType, contentBytes: photo.contentBytes, contentId: cid });
    budget.faces.set(address, cid);
    return cid;
  } catch {
    return null;
  }
}

/**
 * How one of the reply's own files goes out (QA 12-14 #1). A file the body shows in place
 * travels inside the message only: as itself ({ contentId }) or, when it had to be made
 * smaller, as the smaller copy already in budget.inline ({ skip: true }: not attached a second
 * time; the requester's mail listed every pasted screenshot as an attachment below the picture).
 * Any other file is an ordinary attachment ({}).
 */
export function ownFilePart(budget, attachmentId) {
  if (!budget || attachmentId === null || attachmentId === undefined) return {};
  const contentId = budget.reused.get(attachmentId);
  if (contentId) return { contentId };
  if (budget.inline.some((a) => a.ownId === attachmentId)) return { skip: true };
  return {};
}

/** The attachments to send for the pictures and photos the budget took (the reply's own files excluded). */
export function inlineAttachments(budget) {
  return (budget?.inline || []).map(({ name, contentType, contentBytes, contentId }) => ({ name, contentType, contentBytes, contentId }));
}

export default {
  createInlineBudget, pickPicture, inlinePictures, faceFor, inlineAttachments, ownFilePart, pictureTag, signatureCap, inSignatureBlock,
  shrinkPicture, loadSharp, notIncludedHtml, plainTextPictures,
};
