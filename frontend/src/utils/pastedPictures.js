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

/**
 * IndexedDB behind the small promise interface. Review round 2: a write only
 * counts once its transaction has COMMITTED (a quota error surfaces at commit,
 * as an abort, after the request itself succeeded); another tab upgrading the
 * database closes this connection (versionchange), and a closed connection is
 * dropped so the next call opens a fresh one.
 */
export function indexedDbBackend(factory) {
  let opened = null;
  const open = () => {
    if (!opened) {
      opened = new Promise((resolve, reject) => {
        const req = factory.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'key' });
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => { try { db.close(); } catch { /* already closed */ } opened = null; };
          db.onclose = () => { opened = null; };
          resolve(db);
        };
        req.onerror = () => { opened = null; reject(req.error || new Error('IndexedDB unavailable')); };
        req.onblocked = () => { opened = null; reject(new Error('IndexedDB blocked')); };
      });
    }
    return opened;
  };
  // Run `fn(store)` in one transaction; resolve with its result when the transaction completes.
  const run = async (mode, fn) => {
    let db = await open();
    let tx;
    try {
      tx = db.transaction(STORE, mode);
    } catch (err) {
      // A connection closed under us (InvalidStateError): drop it and open again once.
      opened = null;
      db = await open();
      tx = db.transaction(STORE, mode);
    }
    return new Promise((resolve, reject) => {
      let result;
      const req = fn(tx.objectStore(STORE));
      if (req) req.onsuccess = () => { result = req.result; };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      tx.onerror = () => reject(tx.error || req?.error || new Error('IndexedDB transaction failed'));
    });
  };
  return {
    getAll: async () => (await run('readonly', (s) => s.getAll())) || [],
    put: async (record) => { await run('readwrite', (s) => s.put(record)); },
    delete: async (key) => { await run('readwrite', (s) => s.delete(key)); },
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

// Two tabs on one ticket (review round 2): each tab keeps its own pictures
// (ticket :: tab session :: name), so tab B's "pasted-image-1" never overwrites
// tab A's. The session id lives in sessionStorage (one per tab, kept on reload).
const SESSION_KEY = 'tp_draft_session';
let fallbackSession = null;
export function draftSessionId() {
  try {
    let id = sessionStorage.getItem(SESSION_KEY);
    if (!id) {
      id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem(SESSION_KEY, id);
    }
    return id;
  } catch {
    if (!fallbackSession) fallbackSession = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    return fallbackSession;
  }
}
const recordKey = (ticketId, name, session = draftSessionId()) => `${ticketId}::${session}::${clean(name)}`;
const byTicket = (ticketId) => (r) => String(r?.ticketId) === String(ticketId);
const bySession = (session) => (r) => r?.session === session;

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
  const session = draftSessionId();
  let ok = true;
  try {
    // Only this tab's pictures of the ticket are replaced; another tab's stay.
    const mine = ((await db.getAll()) || []).filter(byTicket(ticketId)).filter(bySession(session));
    const wanted = new Set(list.map((f) => recordKey(ticketId, f.name, session)));
    for (const r of mine) if (!wanted.has(r.key)) await db.delete(r.key);
    for (const file of list) {
      const key = recordKey(ticketId, file.name, session);
      const had = mine.find((r) => r.key === key);
      if (had && had.size === file.size && had.lastModified === file.lastModified) continue;
      try {
        await db.put({
          key, ticketId: String(ticketId), session, name: file.name, type: file.type || 'image/png',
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

/**
 * The pictures kept with the ticket's draft, as files ([] when none): this
 * tab's own, else (the draft was written in a tab now closed) those of the tab
 * that kept pictures for this ticket last.
 */
export async function restorePastedPictures(ticketId) {
  const db = store();
  if (!db) return [];
  try {
    const all = ((await db.getAll()) || []).filter(byTicket(ticketId));
    let mine = all.filter(bySession(draftSessionId()));
    if (!mine.length && all.length) {
      const newest = [...all].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
      mine = all.filter(bySession(newest.session));
    }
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
