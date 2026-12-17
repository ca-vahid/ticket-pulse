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
 * The draft keeps its pictures (review round 1): as Blobs in IndexedDB, one
 * record per ticket + name with the time it was kept, never in localStorage
 * (data URLs there filled the browser's storage and then the text draft could
 * not be saved on any ticket). All tickets together keep at most
 * STASH_TOTAL_BYTES (oldest out first); a ticket's pictures go when its text
 * draft is gone or after STASH_MAX_AGE_MS.
 */

export const STASH_TOTAL_BYTES = 30 * 1024 * 1024;
export const STASH_MAX_AGE_MS = 14 * 24 * 3600 * 1000;

// \s covers the no-break space as well.
const MARKER_RE = /\[Image:(?:\s|&nbsp;|&#160;)*([^\]<]+?)\]/gi;

const clean = (name) => String(name || '').replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim().toLowerCase();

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

/** The pictures the message names that are not held (a restored draft whose picture was lost). */
export function missingPictures(files, html, text) {
  const held = new Set((Array.isArray(files) ? files : []).map((f) => clean(f?.name)));
  return [...markerNames(html, text)].filter((name) => !held.has(name));
}

const escapeAttr = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The editor's preview of a pasted picture (both editors read it back to the
 * marker). Focusable, so the picture tools reach it from the keyboard.
 */
export function thumbHtml(name, src) {
  const n = escapeAttr(name);
  return `<img class="tp-editor-thumb" data-tp-img="${n}" alt="[Image: ${n}]" title="${n}" tabindex="0" src="${escapeAttr(src)}">`;
}

/**
 * Html coming into the editor from outside (a restored draft): each
 * "<i>[Image: name]</i>" the host can show (`resolve(name)` gives a URL) becomes
 * the preview again. Anything else is left as it is.
 */
export function markersToThumbs(html, resolve) {
  const source = String(html || '');
  if (typeof resolve !== 'function' || !/\[Image:/i.test(source)) return source;
  return source.replace(/<(i|em)>\s*(\[Image:(?:\s|&nbsp;|&#160;)*([^\]<]+?)\])\s*<\/\1>/gi, (whole, _tag, _marker, raw) => {
    const name = String(raw).replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
    let src = null;
    try { src = resolve(name); } catch { src = null; }
    return src ? thumbHtml(name, src) : whole;
  });
}

/** The highest N among "pasted-image-N.ext" names (files or plain names), so the next paste does not reuse one. */
export function highestPasteNumber(items) {
  let max = 0;
  for (const item of items || []) {
    const name = typeof item === 'string' ? item : item?.name;
    const m = /^pasted-image-(\d+)\./i.exec(String(name || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/** What a set of kept pictures is: names, sizes and edit times (an annotation changes it). */
export function picturesSignature(files) {
  return (Array.isArray(files) ? files : [])
    .map((f) => `${clean(f?.name)}:${f?.size ?? 0}:${f?.lastModified ?? 0}`)
    .sort()
    .join('|');
}

// ── The store ──────────────────────────────────────────────────────────────
// A tiny promise interface over IndexedDB, swappable in tests (memoryBackend).
const DB_NAME = 'tp-composer';
const STORE = 'pastedPictures';

function idbRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

export function indexedDbBackend(factory) {
  let opened = null;
  const open = () => {
    if (!opened) {
      opened = new Promise((resolve, reject) => {
        const req = factory.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'key' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => { opened = null; reject(req.error || new Error('IndexedDB unavailable')); };
        req.onblocked = () => { opened = null; reject(new Error('IndexedDB blocked')); };
      });
    }
    return opened;
  };
  const store = async (mode) => (await open()).transaction(STORE, mode).objectStore(STORE);
  return {
    getAll: async () => idbRequest((await store('readonly')).getAll()),
    put: async (record) => { await idbRequest((await store('readwrite')).put(record)); },
    delete: async (key) => { await idbRequest((await store('readwrite')).delete(key)); },
  };
}

/** In-memory store (tests; a browser without IndexedDB keeps nothing). `quotaBytes` makes puts past it fail. */
export function memoryBackend({ quotaBytes = Infinity } = {}) {
  const records = new Map();
  const used = () => [...records.values()].reduce((n, r) => n + (r.size || 0), 0);
  return {
    records,
    getAll: async () => [...records.values()],
    put: async (record) => {
      const before = records.get(record.key)?.size || 0;
      if (used() - before + (record.size || 0) > quotaBytes) {
        const err = new Error('The quota has been exceeded.');
        err.name = 'QuotaExceededError';
        throw err;
      }
      records.set(record.key, record);
    },
    delete: async (key) => { records.delete(key); },
  };
}

let backend;
/** Test seam: the store to use (null = none; undefined = IndexedDB when the browser has it). */
export function _setPictureBackend(next) { backend = next; }
function store() {
  if (backend !== undefined) return backend;
  try {
    backend = typeof indexedDB !== 'undefined' && indexedDB ? indexedDbBackend(indexedDB) : null;
  } catch {
    backend = null;
  }
  return backend;
}

const recordKey = (ticketId, name) => `${ticketId}::${clean(name)}`;
const byTicket = (ticketId) => (r) => String(r?.ticketId) === String(ticketId);

/** Oldest first, until all the kept pictures fit in STASH_TOTAL_BYTES. */
async function enforceCap(db, cap = STASH_TOTAL_BYTES) {
  const all = (await db.getAll()) || [];
  let total = all.reduce((n, r) => n + (r.size || 0), 0);
  for (const r of [...all].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))) {
    if (total <= cap) break;
    await db.delete(r.key);
    total -= r.size || 0;
  }
}

/**
 * Keep exactly these pictures with the ticket's draft (others of the ticket go).
 * Never throws; true when everything was kept. A picture that does not fit
 * (storage full) is left out, the others are still kept.
 */
export async function stashPastedPictures(ticketId, files, { now = Date.now(), cap = STASH_TOTAL_BYTES } = {}) {
  const db = store();
  if (!db) return false;
  const list = (Array.isArray(files) ? files : []).filter(Boolean);
  let ok = true;
  try {
    const mine = ((await db.getAll()) || []).filter(byTicket(ticketId));
    const wanted = new Set(list.map((f) => recordKey(ticketId, f.name)));
    for (const r of mine) if (!wanted.has(r.key)) await db.delete(r.key);
    for (const file of list) {
      const key = recordKey(ticketId, file.name);
      const had = mine.find((r) => r.key === key);
      if (had && had.size === file.size && had.lastModified === file.lastModified) continue;
      try {
        await db.put({
          key, ticketId: String(ticketId), name: file.name, type: file.type || 'image/png',
          size: file.size || 0, lastModified: file.lastModified || now, createdAt: now, blob: file,
        });
      } catch {
        ok = false; // storage full: this picture stays out of the draft
      }
    }
    await enforceCap(db, cap);
  } catch {
    return false;
  }
  return ok;
}

/** The pictures kept with the ticket's draft, as files ([] when none). */
export async function restorePastedPictures(ticketId) {
  const db = store();
  if (!db) return [];
  try {
    const mine = ((await db.getAll()) || []).filter(byTicket(ticketId));
    return mine
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
      .map((r) => {
        try { return new File([r.blob], r.name, { type: r.type || r.blob?.type || 'image/png', lastModified: r.lastModified || Date.now() }); } catch { return null; }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

export async function forgetPastedPictures(ticketId) {
  const db = store();
  if (!db) return;
  try {
    for (const r of ((await db.getAll()) || []).filter(byTicket(ticketId))) await db.delete(r.key);
  } catch { /* nothing kept */ }
}

/**
 * Clear out what no draft needs: pictures older than STASH_MAX_AGE_MS, and
 * those of a ticket whose text draft is gone (`hasDraft(ticketId)` false).
 */
export async function sweepPastedPictures({ hasDraft = () => true, now = Date.now(), maxAge = STASH_MAX_AGE_MS } = {}) {
  const db = store();
  if (!db) return 0;
  let removed = 0;
  try {
    for (const r of (await db.getAll()) || []) {
      let draft = true;
      try { draft = hasDraft(r.ticketId); } catch { draft = true; }
      if (now - (r.createdAt || 0) > maxAge || !draft) {
        await db.delete(r.key);
        removed += 1;
      }
    }
  } catch { /* the next sweep tries again */ }
  return removed;
}
