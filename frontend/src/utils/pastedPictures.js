/**
 * Pictures pasted into the ticket composer (QA 12-14 #1).
 *
 * A pasted screenshot is part of the message, not a file the agent attached: it
 * shows where it was pasted, it gets no chip under the editor, and a picture
 * taken out of the text again is not sent (and so never stored on the ticket).
 * The editor hands on "[Image: name]" at the picture's place; the file rides
 * with the message only while that marker is still in the text, and the server
 * puts the picture back in place (inside the e-mail, cid:) from it.
 *
 * The draft stash (localStorage) keeps the pictures too, as data URLs under
 * their own key, so a draft restored on this ticket shows them again. Kept
 * small: past STASH_MAX_CHARS the rest are left out and come back as the
 * "[Image: name]" text only.
 */

export const STASH_MAX_CHARS = 2.5 * 1024 * 1024;

const MARKER_RE = /\[Image:(?:\s|&nbsp;|&#160;|\u00a0)*([^\]<]+?)\]/gi;

const clean = (name) => String(name || '').replace(/&nbsp;|&#160;|\u00a0/gi, ' ').replace(/&amp;/gi, '&').trim().toLowerCase();

/** The picture names the message still carries (lower case). */
export function markerNames(...texts) {
  const names = new Set();
  for (const text of texts) {
    for (const m of String(text || '').matchAll(MARKER_RE)) {
      const name = clean(m[1]);
      if (name) names.add(name);
    }
  }
  return names;
}

/** The pasted files whose picture is still in the message. */
export function pastedInBody(files, html, text) {
  const list = Array.isArray(files) ? files : [];
  if (!list.length) return [];
  const names = markerNames(html, text);
  return list.filter((f) => f && names.has(clean(f.name)));
}

const escapeAttr = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The editor's preview of a pasted picture (both editors read it back to the marker). */
export function thumbHtml(name, src) {
  const n = escapeAttr(name);
  return `<img class="tp-editor-thumb" data-tp-img="${n}" alt="[Image: ${n}]" title="${n}" src="${escapeAttr(src)}">`;
}

/**
 * Html coming into the editor from outside (a restored draft): each
 * "<i>[Image: name]</i>" the host can show (`resolve(name)` gives a URL) becomes
 * the preview again. Anything else is left as it is.
 */
export function markersToThumbs(html, resolve) {
  const source = String(html || '');
  if (typeof resolve !== 'function' || !/\[Image:/i.test(source)) return source;
  return source.replace(/<(i|em)>\s*(\[Image:(?:\s|&nbsp;|&#160;|\u00a0)*([^\]<]+?)\])\s*<\/\1>/gi, (whole, _tag, _marker, raw) => {
    const name = String(raw).replace(/&nbsp;|&#160;|\u00a0/gi, ' ').replace(/&amp;/gi, '&').trim();
    let src = null;
    try { src = resolve(name); } catch { src = null; }
    return src ? thumbHtml(name, src) : whole;
  });
}

/** The highest N among "pasted-image-N.ext" names, so the next paste does not reuse one. */
export function highestPasteNumber(files) {
  let max = 0;
  for (const f of files || []) {
    const m = /^pasted-image-(\d+)\./i.exec(String(f?.name || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

// ── The draft stash ────────────────────────────────────────────────────────
export const stashKey = (ticketId) => `tp_ticket_draft_pictures_${ticketId}`;

const dataUrls = new WeakMap();

function readAsDataUrl(file) {
  if (dataUrls.has(file)) return Promise.resolve(dataUrls.get(file));
  return new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onload = () => { const url = typeof reader.result === 'string' ? reader.result : null; if (url) dataUrls.set(file, url); resolve(url); };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    } catch {
      resolve(null);
    }
  });
}

/** Keep these pictures with the ticket's draft (replaces what was kept). Never throws. */
export async function stashPastedPictures(ticketId, files) {
  const list = Array.isArray(files) ? files.filter(Boolean) : [];
  try {
    if (!list.length) { localStorage.removeItem(stashKey(ticketId)); return; }
    const kept = [];
    let used = 0;
    for (const file of list) {
      const url = await readAsDataUrl(file);
      if (!url || used + url.length > STASH_MAX_CHARS) continue;
      used += url.length;
      kept.push({ name: file.name, type: file.type || 'image/png', url });
    }
    if (kept.length) localStorage.setItem(stashKey(ticketId), JSON.stringify(kept));
    else localStorage.removeItem(stashKey(ticketId));
  } catch { /* storage full or unavailable: the draft keeps its text */ }
}

function dataUrlToFile({ name, type, url }) {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(String(url || ''));
  if (!m || !m[2]) return null;
  const bin = atob(m[3]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const file = new File([bytes], String(name || 'pasted-image.png'), { type: type || m[1] || 'image/png' });
  dataUrls.set(file, url);
  return file;
}

/** The pictures kept with the ticket's draft, as files ([] when none). */
export function restorePastedPictures(ticketId) {
  try {
    const raw = localStorage.getItem(stashKey(ticketId));
    if (!raw) return [];
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.map((item) => { try { return dataUrlToFile(item); } catch { return null; } }).filter(Boolean);
  } catch {
    return [];
  }
}

export function forgetPastedPictures(ticketId) {
  try { localStorage.removeItem(stashKey(ticketId)); } catch { /* nothing kept */ }
}
