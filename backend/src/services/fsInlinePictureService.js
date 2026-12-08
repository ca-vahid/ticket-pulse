import crypto from 'node:crypto';
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import settingsRepository from './settingsRepository.js';
import { isQuietHours } from '../utils/quietHours.js';

/**
 * FreshService exit A4, part 2: the pictures pasted inside descriptions and
 * replies (2 Dec 2026, Vahid: "start building the pictures part").
 *
 * FreshService-born tickets show their pasted pictures straight from
 * attachment.freshservice.com (`<img src=".../inline/attachment?token=…">`).
 * Those links die with FreshService on 30 Dec. For each such picture this:
 *   1. downloads it once (the link needs no FreshService login and is not an
 *      API call, so it does not touch the 500 a minute budget);
 *   2. stores it in our private storage as an attachment of the ticket, or of
 *      the reply it sits in (source 'fs_inline');
 *   3. keeps the writer's <img> tag exactly (width, height, style, alt) but
 *      drops its freshservice.com src and adds data-tp-picture="<attachment id>"
 *      and loading="lazy". The ticket page fills it from the signed-in
 *      attachment download, so it draws at the writer's size, as it did in
 *      FreshService. (2 Dec 2026: an "[Image: name]" placeholder lost that size;
 *      a 2400x2400 signature picture drawn at 100x100 is common.)
 * Nothing new is served: no public link, no SAS link in stored HTML. The copied
 * pictures are part of their message, so the app's attachment list leaves them out.
 *
 * Undo: before a body is changed, its original HTML is written to storage
 * (`fs-inline-undo/ws-<n>/ticket-<id>/<description|entry-<id>>.json`). The
 * update only applies when the body is still the one that was read, and it
 * is plain SQL, so tickets.updated_at never moves and nothing fires.
 *
 * Order: it follows the final import (part 1) of the same workspace, taking
 * only tickets part 1 has already read, because part 1's conversation upsert
 * writes FreshService's HTML back into a reply. Deleted, spam and noise tickets
 * are left out. A picture that cannot be downloaded (gone, not an image) stays
 * as it was and is counted.
 *
 * Pace: quiet hours only, one ticket at a time, at most PARALLEL downloads at
 * once. Resumable: `fs_inline_pictures_state` in app_settings;
 * `fs_inline_pictures_enabled=false` pauses it; FS_INLINE_PICTURES_ENABLED=false
 * keeps the driver from starting.
 */

const STATE_KEY = 'fs_inline_pictures_state';
const ENABLED_KEY = 'fs_inline_pictures_enabled';
const FINAL_IMPORT_KEY = 'fs_final_import_state';
const TICK_MS = 20 * 1000;
export const TICKETS_PER_TICK = 20;
export const PARALLEL = 3;
export const MAX_PICTURE_BYTES = 20 * 1024 * 1024;
export const SOURCE = 'fs_inline';
const MARK = 'attachment.freshservice.com/inline/attachment';

// Any <img …> whose src is a FreshService inline-attachment link.
const IMG_RE = /<img\b[^>]*\ssrc\s*=\s*(["'])(https?:\/\/attachment\.freshservice\.com\/inline\/attachment\?[^"']+)\1[^>]*>/gi;

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/tiff': 'tif', 'image/x-icon': 'ico' };

/** The FreshService pictures in a body: [{ tag, url, key }], one per distinct link, in order. */
export function findPictures(html) {
  const out = [];
  const seen = new Set();
  for (const m of String(html || '').matchAll(IMG_RE)) {
    const url = m[2].replace(/&amp;/g, '&');
    if (seen.has(url)) continue;
    seen.add(url);
    const dataId = (m[0].match(/\sdata-id\s*=\s*["']?(\d{3,})/i) || [])[1] || null;
    const key = dataId || crypto.createHash('sha1').update(url).digest('hex').slice(0, 16);
    out.push({ url, key });
  }
  return out;
}

/**
 * Point every <img> whose link was stored at its attachment: the src goes, and
 * data-tp-picture="<id>" (plus loading="lazy") comes in; every other attribute
 * stays. `stored` maps link -> attachment id. Links not in it are left alone.
 */
export function rewriteBody(html, stored) {
  return String(html || '').replace(IMG_RE, (tag, _q, rawUrl) => {
    const hit = stored.get(rawUrl.replace(/&amp;/g, '&'));
    const id = hit && typeof hit === 'object' ? hit.id : hit;
    if (!id) return tag;
    // The writer's alt stays; without one, the file name, so text readers and stripped HTML show a name.
    const name = hit && typeof hit === 'object' ? hit.fileName : null;
    const alt = name && !/\salt\s*=/i.test(tag) ? ` alt="${String(name).replace(/"/g, '')}"` : '';
    const bare = tag.replace(/\ssrc\s*=\s*(["'])[^"']*\1/i, '').replace(/\sdata-tp-picture\s*=\s*(["'])[^"']*\1/gi, '');
    const lazy = /\sloading\s*=/i.test(bare) ? '' : ' loading="lazy"';
    return bare.replace(/\s*\/?>$/, (end) => `${alt} data-tp-picture="${Number(id)}"${lazy}${end.includes('/') ? ' />' : '>'}`);
  });
}

/**
 * The picture type of these bytes, from their first bytes (a sent image/* type
 * is trusted only when the bytes agree it is no web page). Null when it is not
 * a picture.
 */
export function pictureType(buffer, sentType = '') {
  const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  const head = b.subarray(0, 16);
  const ascii = b.subarray(0, 256).toString('latin1').trimStart().toLowerCase();
  if (head[0] === 0x89 && head.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (head[0] === 0x42 && head[1] === 0x4d) return 'image/bmp';
  if ((head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x2a && head[3] === 0) || (head[0] === 0x4d && head[1] === 0x4d && head[2] === 0 && head[3] === 0x2a)) return 'image/tiff';
  if (head[0] === 0 && head[1] === 0 && head[2] === 1 && head[3] === 0) return 'image/x-icon';
  if (ascii.startsWith('<svg') || (ascii.startsWith('<?xml') && ascii.includes('<svg'))) return 'image/svg+xml';
  if (/^<(!doctype|html|head|body)/.test(ascii)) return null;
  const sent = String(sentType || '').toLowerCase().split(';')[0].trim();
  return sent.startsWith('image/') ? sent : null;
}

export function pictureFileName(key, contentType) {
  const ext = EXT[String(contentType || '').toLowerCase().split(';')[0].trim()] || 'png';
  return `picture-${key}.${ext}`;
}

const emptyTotals = () => ({ tickets: 0, bodies: 0, pictures: 0, stored: 0, reused: 0, failed: 0, bytes: 0, skippedChanged: 0 });

const CANDIDATE_SQL = `
  SELECT t.id, t.workspace_id AS "workspaceId"
  FROM tickets t
  WHERE t.workspace_id = $1
    AND t.id < $2 AND t.id >= $3
    AND t.origin = 'freshservice'
    AND t.status NOT IN ('Deleted', 'Spam')
    AND (CASE WHEN $5 = 'noise' THEN t.is_noise IS TRUE ELSE t.is_noise IS NOT TRUE END)
    AND (t.description LIKE '%${MARK}%'
         OR EXISTS (SELECT 1 FROM ticket_thread_entries e WHERE e.ticket_id = t.id AND e.body_html LIKE '%${MARK}%'))
  ORDER BY t.id DESC
  LIMIT $4`;

class FsInlinePictureService {
  constructor() {
    this.timer = null;
    this.running = false;
  }

  start() {
    if (this.timer) return;
    if (process.env.FS_INLINE_PICTURES_ENABLED === 'false') return;
    this.timer = setInterval(() => { this.tick().catch((err) => logger.warn(`FS pictures tick failed (non-fatal): ${err.message}`)); }, TICK_MS);
    this.timer.unref?.();
    logger.info('FS pictures driver started (quiet hours only; idle until a plan is armed)');
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async _json(key) {
    try {
      const raw = await settingsRepository.get(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  async state() {
    const s = await this._json(STATE_KEY);
    return s && Array.isArray(s.plan) ? s : null;
  }

  async _save(state) {
    await settingsRepository.set(STATE_KEY, JSON.stringify({ ...state, updatedAt: new Date().toISOString() })).catch(() => {});
  }

  async _enabled() {
    try {
      const raw = await settingsRepository.get(ENABLED_KEY);
      return raw === null || raw === undefined || String(raw) !== 'false';
    } catch {
      return true;
    }
  }

  async arm(workspaceIds, { note = null } = {}) {
    // An entry may be { workspaceId, scope: 'noise' }: follows the final import's noise lap (7 Dec 2026).
    const plan = workspaceIds.map((entry) => {
      const o = entry && typeof entry === 'object' ? entry : { workspaceId: entry };
      return { workspaceId: Number(o.workspaceId), beforeId: null, scope: o.scope === 'noise' ? 'noise' : 'tickets', done: false, totals: emptyTotals() };
    });
    const state = { plan, current: 0, done: false, armedAt: new Date().toISOString(), note };
    await this._save(state);
    return state;
  }

  /**
   * The lowest ticket id part 1 has finished in this workspace: tickets at or
   * above it are safe to change. 0 when part 1 is done there; null when part 1
   * has not started there (wait).
   */
  async _floorFor(workspaceId) {
    const fi = await this._json(FINAL_IMPORT_KEY);
    const item = (fi?.plan || []).find((p) => Number(p.workspaceId) === Number(workspaceId));
    if (!item) return 0; // not in part 1's plan: nothing will rewrite its replies
    if (item.done) return 0;
    if (item.beforeId === null || item.beforeId === undefined) return null;
    return Number(item.beforeId);
  }

  async _attachments() { return (await import('./attachmentService.js')).default; }

  async _download(url) {
    const { default: axios } = await import('axios');
    const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 30_000, maxContentLength: MAX_PICTURE_BYTES, validateStatus: (s) => s === 200 });
    const buffer = Buffer.from(res.data);
    // FreshService serves these as application/octet-stream (2 Dec 2026 probe), so the type comes from the bytes.
    const contentType = pictureType(buffer, res.headers?.['content-type']);
    if (!contentType) throw new Error(`not a picture (${String(res.headers?.['content-type'] || 'no type')})`);
    return { buffer, contentType };
  }

  /**
   * Store one body's pictures. Returns { ids: Map(url -> attachment id), stored, reused, failed, bytes }.
   * Resumable: the blob name is fixed per ticket, body and picture, so a picture stored on an
   * earlier run is found and reused instead of downloaded again.
   */
  async _storePictures(ticket, threadEntryId, pictures) {
    const attachments = await this._attachments();
    const out = { ids: new Map(), stored: 0, reused: 0, failed: 0, bytes: 0 };
    const scope = threadEntryId ? `e${threadEntryId}` : 'd';
    const queue = [...pictures];
    const worker = async () => {
      while (queue.length) {
        const p = queue.shift();
        const prefix = `fs-inline/ws-${ticket.workspaceId}/t${ticket.id}-${scope}-${p.key}`;
        const existing = await prisma.ticketAttachment.findFirst({ where: { ticketId: ticket.id, source: SOURCE, blobName: { startsWith: `${prefix}.` } }, select: { id: true, fileName: true } }).catch(() => null);
        if (existing) { out.ids.set(p.url, { id: existing.id, fileName: existing.fileName }); out.reused += 1; continue; }
        try {
          const { buffer, contentType } = await this._download(p.url);
          const fileName = pictureFileName(p.key, contentType);
          const blobName = `${prefix}.${fileName.split('.').pop()}`;
          await attachments._container().getBlockBlobClient(blobName).uploadData(buffer, {
            blobHTTPHeaders: { blobContentType: contentType, blobContentDisposition: `inline; filename="${fileName}"` },
          });
          const created = await prisma.ticketAttachment.create({
            data: { workspaceId: ticket.workspaceId, ticketId: ticket.id, threadEntryId: threadEntryId || null, fileName, contentType, sizeBytes: buffer.length, blobName, source: SOURCE, uploadedBy: null },
          });
          out.ids.set(p.url, { id: created.id, fileName });
          out.stored += 1;
          out.bytes += buffer.length;
        } catch (err) {
          if (err?.code === 'P2002') { // stored by a concurrent run: reuse it
            const row = await prisma.ticketAttachment.findFirst({ where: { ticketId: ticket.id, source: SOURCE, blobName: { startsWith: `${prefix}.` } }, select: { id: true, fileName: true } }).catch(() => null);
            if (row) { out.ids.set(p.url, { id: row.id, fileName: row.fileName }); out.reused += 1; continue; }
          }
          out.failed += 1;
          logger.debug(`FS pictures: ticket ${ticket.id} picture ${p.key} not stored: ${err.message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, pictures.length) }, worker));
    return out;
  }

  async _writeUndo(ticket, label, original) {
    const attachments = await this._attachments();
    const blobName = `fs-inline-undo/ws-${ticket.workspaceId}/ticket-${ticket.id}/${label}.json`;
    const blob = attachments._container().getBlockBlobClient(blobName);
    // The first original wins: a later lap must never overwrite it with an already-changed body.
    if (await blob.exists().catch(() => false)) return;
    const body = Buffer.from(JSON.stringify({ ticketId: ticket.id, label, savedAt: new Date().toISOString(), html: original }));
    await blob.uploadData(body, { blobHTTPHeaders: { blobContentType: 'application/json' } });
  }

  /** One ticket: its description, then each reply that shows FreshService pictures. */
  async processTicket(ticket) {
    const totals = emptyTotals();
    const row = (await prisma.$queryRawUnsafe('SELECT id, workspace_id AS "workspaceId", description FROM tickets WHERE id = $1', ticket.id))[0];
    if (!row) return totals;
    const bodies = [];
    if (String(row.description || '').includes(MARK)) bodies.push({ kind: 'description', id: null, html: row.description });
    const entries = await prisma.$queryRawUnsafe(`SELECT id, body_html AS html FROM ticket_thread_entries WHERE ticket_id = $1 AND body_html LIKE '%${MARK}%' ORDER BY id`, ticket.id);
    for (const e of entries) bodies.push({ kind: 'entry', id: e.id, html: e.html });

    for (const b of bodies) {
      const pictures = findPictures(b.html);
      if (!pictures.length) continue;
      totals.bodies += 1;
      totals.pictures += pictures.length;
      const res = await this._storePictures(row, b.id, pictures);
      totals.stored += res.stored;
      totals.reused += res.reused;
      totals.failed += res.failed;
      totals.bytes += res.bytes;
      if (!res.ids.size) continue;
      const next = rewriteBody(b.html, res.ids);
      if (next === b.html) continue;
      await this._writeUndo(row, b.kind === 'description' ? 'description' : `entry-${b.id}`, b.html);
      // Only if the body is still the one read; plain SQL, so updated_at stays and nothing fires.
      const changed = b.kind === 'description'
        ? await prisma.$executeRawUnsafe('UPDATE tickets SET description = $2 WHERE id = $1 AND description = $3', row.id, next, b.html)
        : await prisma.$executeRawUnsafe('UPDATE ticket_thread_entries SET body_html = $2 WHERE id = $1 AND body_html = $3', b.id, next, b.html);
      if (!Number(changed)) totals.skippedChanged += 1;
    }
    totals.tickets = 1;
    return totals;
  }

  async tick(now = new Date(), { force = false } = {}) {
    if (this.running) return { skipped: 'running' };
    if (!force && !isQuietHours(now)) return { skipped: 'working_hours' };
    if (!(await this._enabled())) return { skipped: 'disabled' };
    const attachments = await this._attachments();
    if (!attachments.isConfigured()) return { skipped: 'storage_not_configured' };
    const state = await this.state();
    if (!state) return { skipped: 'not_armed' };
    if (state.done) return { skipped: 'done' };
    const item = state.plan[state.current];
    if (!item) {
      await this._save({ ...state, done: true, finishedAt: new Date().toISOString() });
      return { skipped: 'done' };
    }
    const floor = await this._floorFor(item.workspaceId);
    if (floor === null) return { skipped: 'waiting_for_final_import' };

    this.running = true;
    try {
      const beforeId = item.beforeId ?? 2147483647;
      const rows = await prisma.$queryRawUnsafe(CANDIDATE_SQL, item.workspaceId, beforeId, floor, TICKETS_PER_TICK, item.scope === 'noise' ? 'noise' : 'tickets');
      if (!rows.length) {
        // Caught up with part 1 (floor > 0): wait for it to read more. Done only when part 1 is done here.
        if (floor > 0) return { skipped: 'waiting_for_final_import', workspaceId: item.workspaceId, floor };
        const plan = state.plan.map((p, i) => (i === state.current ? { ...p, done: true, finishedAt: new Date().toISOString() } : p));
        const last = state.current + 1 >= plan.length;
        await this._save({ ...state, plan, current: state.current + 1, done: last, ...(last ? { finishedAt: new Date().toISOString() } : {}) });
        logger.info(`FS pictures: ws${item.workspaceId} finished (${JSON.stringify(item.totals)})${last ? ' — plan complete' : ''}`);
        return { finished: item.workspaceId, done: last };
      }
      const totals = { ...emptyTotals(), ...(item.totals || {}) };
      let cursor = item.beforeId;
      for (const r of rows) {
        try {
          const t = await this.processTicket(r);
          for (const k of Object.keys(emptyTotals())) totals[k] += t[k] || 0;
          cursor = r.id;
        } catch (err) {
          logger.warn(`FS pictures: ticket ${r.id} failed, will retry: ${err.message}`);
          break;
        }
      }
      const plan = state.plan.map((p, i) => (i === state.current ? { ...p, beforeId: cursor, totals } : p));
      await this._save({ ...state, plan });
      return { workspaceId: item.workspaceId, cursor, totals };
    } finally {
      this.running = false;
    }
  }

  /**
   * Put a ticket's description and replies back as they were before their
   * pictures were rewritten, from the undo files. The copied pictures stay
   * stored (and out of the attachment list). Returns the bodies restored.
   */
  async restore(ticketId) {
    const row = (await prisma.$queryRawUnsafe('SELECT id, workspace_id AS "workspaceId" FROM tickets WHERE id = $1', Number(ticketId)))[0];
    if (!row) return [];
    const container = (await this._attachments())._container();
    const restored = [];
    for await (const item of container.listBlobsFlat({ prefix: `fs-inline-undo/ws-${row.workspaceId}/ticket-${row.id}/` })) {
      const saved = JSON.parse((await container.getBlockBlobClient(item.name).downloadToBuffer()).toString('utf8'));
      if (saved.label === 'description') {
        await prisma.$executeRawUnsafe('UPDATE tickets SET description = $2 WHERE id = $1', row.id, saved.html);
      } else {
        const entryId = Number(String(saved.label).replace('entry-', ''));
        await prisma.$executeRawUnsafe('UPDATE ticket_thread_entries SET body_html = $2 WHERE id = $1 AND ticket_id = $3', entryId, saved.html, row.id);
      }
      restored.push(saved.label);
    }
    logger.info(`FS pictures: ticket ${row.id} restored from undo (${restored.join(', ') || 'nothing to restore'})`);
    return restored;
  }

  async status() {
    const state = await this.state();
    return state ? { armed: true, ...state, quietHoursNow: isQuietHours(), enabled: await this._enabled() } : { armed: false };
  }
}

const fsInlinePictureService = new FsInlinePictureService();
export { FsInlinePictureService };
export default fsInlinePictureService;
