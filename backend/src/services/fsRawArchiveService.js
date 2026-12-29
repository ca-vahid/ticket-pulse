import zlib from 'node:zlib';
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import settingsRepository from './settingsRepository.js';
import { isQuietHours } from '../utils/quietHours.js';
import { shouldYield } from './fsFinalImportService.js';
import { findPictures } from './fsInlinePictureService.js';

/**
 * FreshService exit A4, part 3: the raw archive (Vahid, 7 Dec 2026: "FS won't help us
 * with an export, so we have to do it ourselves fully"; FreshService ends ~30 Dec).
 *
 * Parts 1 and 2 copy what Ticket Pulse shows: conversations, files and pictures.
 * This keeps everything else FreshService holds, as FreshService returns it, in
 * private blob storage (one gzipped JSON per ticket, `fs-archive/ws-N/ticket-<fsId>.json.gz`):
 * the full ticket with every field and custom field, the requester, every
 * conversation, the full activity log, time entries, and the raw survey response.
 * First it saves the account's lists once (`fs-archive/account/*.json.gz`):
 * requesters, agents, groups, departments, locations, roles, workspaces, form
 * fields, SLA policies, business hours, service catalog (with each item's form),
 * canned responses, vendors, products, software, assets, purchase orders,
 * contracts, announcements, onboarding requests, and the knowledge base with its
 * articles, their files and pictures.
 *
 * GETs only; nothing in Ticket Pulse changes. Every FreshService-born ticket in a
 * workspace (noise, deleted and spam too), newest first. Quiet hours only, after
 * part 1 has finished, yielding like part 1. Resumable: plan and cursor in
 * app_settings `fs_raw_archive_state`; `fs_raw_archive_enabled=false` pauses it.
 */

const STATE_KEY = 'fs_raw_archive_state';
const ENABLED_KEY = 'fs_raw_archive_enabled';
const FINAL_IMPORT_KEY = 'fs_final_import_state';
const TICK_MS = 20 * 1000;
export const MIN_GAP_MS = process.env.NODE_ENV === 'test' ? 0 : 400;
export const TICKETS_PER_TICK = 20;
// Tickets archived side by side (Vahid, 13 Dec 2026: speed it up). One at a time ran at ~14 a minute
// because each FreshService read takes about a second; three overlap that wait while MIN_GAP_MS still
// spaces the calls (at most ~150 a minute) and the yield checks still give way to people.
export const ARCHIVE_CONCURRENCY = 3;
export const INCLUDED_CONVERSATIONS = 10;
const MAX_PAGES = 30;
// Activity pages are 20 each; 50 keeps 1,000 (alert tickets can have more: then `activitiesTruncated`).
export const MAX_ACTIVITY_PAGES = 50;
const MAX_LIST_PAGES = 300;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const TICKET_INCLUDE = 'conversations,requester,requested_for,stats';

export const blobNameFor = (workspaceId, fsId) => `fs-archive/ws-${Number(workspaceId)}/ticket-${String(fsId)}.json.gz`;
/** A catch-up lap writes beside the first copy, never over it: a ticket trashed since then has lost its activities. */
export const catchUpBlobNameFor = (workspaceId, fsId) => blobNameFor(workspaceId, fsId).replace(/\.json\.gz$/, '-catchup.json.gz');
export const accountBlobName = (name) => `fs-archive/account/${name}.json.gz`;

/** The account's lists: [file name, path]. */
export const ACCOUNT_LISTS = [
  ['requesters', '/requesters'], ['requester_groups', '/requester_groups'], ['agents', '/agents'], ['groups', '/groups'],
  ['departments', '/departments'], ['locations', '/locations'], ['roles', '/roles'], ['workspaces', '/workspaces'],
  ['ticket_form_fields', '/ticket_form_fields'], ['sla_policies', '/sla_policies'], ['business_hours', '/business_hours'],
  ['service_catalog_categories', '/service_catalog/categories'], ['service_catalog_items', '/service_catalog/items'],
  ['canned_response_folders', '/canned_response_folders'], ['canned_responses', '/canned_responses'],
  ['vendors', '/vendors'], ['products', '/products'], ['applications', '/applications'], ['asset_types', '/asset_types'],
  ['assets', '/assets'], ['purchase_orders', '/purchase_orders'], ['contracts', '/contracts'], ['announcements', '/announcements'],
  ['onboarding_requests', '/onboarding_requests'], ['solution_categories', '/solutions/categories'],
];

// A catch-up lap (`changedSince`, 29 Dec 2026) takes only what the first lap cannot hold: tickets
// created or changed in FreshService since then, and tickets adopted as Ticket Pulse-owned, whose
// FreshService record the first lap skipped. Without it ($N null) every FreshService-born ticket.
const inScope = (param) => `(
      (${param}::timestamptz IS NULL AND t.origin = 'freshservice')
      OR (${param}::timestamptz IS NOT NULL AND (
        COALESCE(t.mirror_state, '') = 'adopted'
        OR (t.origin = 'freshservice' AND (t.created_at >= ${param}::timestamptz OR t.freshservice_updated_at >= ${param}::timestamptz))
      ))
    )`;

const TICKET_SQL = `
  SELECT t.id, t.workspace_id AS "workspaceId", t.freshservice_ticket_id::text AS "fsId", (t.csat_response_id IS NOT NULL) AS "hasCsat"
  FROM tickets t
  WHERE t.workspace_id = $1
    AND ${inScope('$4')}
    AND t.freshservice_ticket_id IS NOT NULL
    AND t.id < $2
  ORDER BY t.id DESC
  LIMIT $3`;

const COUNT_SQL = `
  SELECT count(*)::int AS n
  FROM tickets t
  WHERE t.workspace_id = $1
    AND ${inScope('$3')}
    AND t.freshservice_ticket_id IS NOT NULL
    AND t.id < $2`;

const emptyTotals = () => ({ tickets: 0, conversations: 0, activities: 0, timeEntries: 0, ticketsWithTime: 0, csat: 0, bytes: 0, gone: 0, failed: 0 });
const statusOf = (err) => Number(err?.response?.status || err?.freshserviceStatus || err?.originalError?.response?.status || 0);
/** FreshService pages a ticket's activities with a start_token in next_page_url, not a page number. */
export function startTokenFrom(nextPageUrl) {
  if (!nextPageUrl) return null;
  try {
    return new URL(String(nextPageUrl), 'https://freshservice.invalid').searchParams.get('start_token') || null;
  } catch {
    return null;
  }
}

const firstArray = (data) => {
  const key = Object.keys(data || {}).find((k) => Array.isArray(data[k]));
  return key ? data[key] : [];
};

class FsRawArchiveService {
  constructor() {
    this.timer = null;
    this.running = false;
    this._clients = new Map();
    this._nextCallAt = 0;
  }

  start() {
    if (this.timer) return;
    if (process.env.FS_RAW_ARCHIVE_ENABLED === 'false') return;
    this.timer = setInterval(() => { this.tick().catch((err) => logger.warn(`FS raw archive tick failed (non-fatal): ${err.message}`)); }, TICK_MS);
    this.timer.unref?.();
    logger.info('FS raw archive driver started (quiet hours only; idle until a plan is armed)');
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ---- state -------------------------------------------------------------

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

  /**
   * Arm a plan: the account's lists once (unless `account: false`), then each workspace, newest ticket first.
   * `changedSince` (a date) makes it a catch-up lap; an entry may carry its own: `{ workspaceId, changedSince }`.
   */
  async arm(workspaceIds, { account = true, note = null, changedSince = null } = {}) {
    const plan = workspaceIds.map((entry) => {
      const o = entry && typeof entry === 'object' ? entry : { workspaceId: entry };
      const since = o.changedSince ?? changedSince;
      return { workspaceId: Number(o.workspaceId), beforeId: null, ...(since ? { changedSince: new Date(since).toISOString() } : {}), done: false, totals: emptyTotals() };
    });
    const state = { plan, current: 0, done: false, account: account ? { done: false } : { done: true, skipped: true }, armedAt: new Date().toISOString(), note };
    await this._save(state);
    return state;
  }

  // ---- FreshService and storage ------------------------------------------

  async _client(workspaceId) {
    if (this._clients.has(workspaceId)) return this._clients.get(workspaceId);
    const { createFreshServiceClient } = await import('../integrations/freshservice.js');
    const cfg = await settingsRepository.getFreshServiceConfigForWorkspace(workspaceId);
    if (!cfg?.domain || !cfg?.apiKey) return null;
    const client = createFreshServiceClient(cfg.domain, cfg.apiKey, { priority: 'low', source: 'fs-raw-archive', queueTimeoutMs: 120000 });
    this._clients.set(workspaceId, client);
    return client;
  }

  _limiterStats(client) {
    try { return client?.limiter?.getStats?.() || null; } catch { return null; }
  }

  /** Space every FreshService call MIN_GAP_MS apart, also when several tickets are read at once (each reserves its slot). */
  async _paced(fn) {
    const now = Date.now();
    const slot = Math.max(now, this._nextCallAt);
    this._nextCallAt = slot + MIN_GAP_MS;
    if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
    return fn();
  }

  _read(client, path, params) {
    return this._paced(() => client._fetchWithRetry(path, params ? { params } : undefined)).then((res) => res?.data ?? null);
  }

  /** Every page of a list (100 a page) up to `maxPages`. */
  async _pages(client, path, params = {}, maxPages = MAX_PAGES) {
    const out = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const data = await this._read(client, path, { ...params, per_page: 100, page });
      const rows = firstArray(data);
      out.push(...rows);
      if (rows.length < 100) break;
    }
    return out;
  }

  /**
   * The full activity log. FreshService pages it with a start_token carried in
   * next_page_url (8 Dec 2026: a `page` parameter is ignored, so the first
   * version read page 1 up to 30 times). Stops on no token, the same token, or an
   * empty page.
   */
  async _activities(client, fsId) {
    const out = [];
    let token = null;
    for (let i = 0; i < MAX_ACTIVITY_PAGES; i += 1) {
      const data = await this._read(client, `/tickets/${fsId}/activities`, token ? { start_token: token } : undefined);
      const rows = data?.activities || [];
      out.push(...rows);
      const next = startTokenFrom(data?.next_page_url);
      if (!rows.length || !next || next === token) return { activities: out, truncated: false };
      token = next;
    }
    return { activities: out, truncated: true };
  }

  async _attachments() { return (await import('./attachmentService.js')).default; }

  async _upload(name, value) {
    const body = zlib.gzipSync(Buffer.from(JSON.stringify(value)));
    const attachments = await this._attachments();
    await attachments._container().getBlockBlobClient(name).uploadData(body, { blobHTTPHeaders: { blobContentType: 'application/gzip' } });
    return body.length;
  }

  async _uploadFile(name, buffer, contentType) {
    const attachments = await this._attachments();
    await attachments._container().getBlockBlobClient(name).uploadData(buffer, { blobHTTPHeaders: { blobContentType: contentType || 'application/octet-stream' } });
    return buffer.length;
  }

  async _download(url) {
    const { default: axios } = await import('axios');
    const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 60_000, maxContentLength: MAX_FILE_BYTES, validateStatus: (s) => s === 200 });
    return { buffer: Buffer.from(res.data), contentType: String(res.headers?.['content-type'] || '') };
  }

  // ---- one ticket --------------------------------------------------------

  async archiveTicket(row, client, { catchUp = false } = {}) {
    let ticket;
    try {
      ticket = (await this._read(client, `/tickets/${row.fsId}`, { include: TICKET_INCLUDE }))?.ticket || null;
    } catch (err) {
      if (statusOf(err) === 404) return { gone: true };
      throw err;
    }
    if (!ticket) return { gone: true };
    let conversations = Array.isArray(ticket.conversations) ? ticket.conversations : [];
    if (conversations.length >= INCLUDED_CONVERSATIONS) {
      conversations = (await this._paced(() => client.fetchTicketConversations(Number(row.fsId)))) || conversations;
    }
    const ticketFields = { ...ticket };
    delete ticketFields.conversations; // kept in full below
    // A deleted ticket still opens, but FreshService answers 404 for its activities and time
    // entries (13 Dec 2026: IT #247711 stopped the walk for hours). Keep the ticket, note the gap.
    const unless404 = (p) => p.catch((err) => (statusOf(err) === 404 ? null : Promise.reject(err)));
    const act = await unless404(this._activities(client, row.fsId));
    const { activities, truncated: activitiesTruncated } = act || { activities: [], truncated: false };
    const timeList = await unless404(this._pages(client, `/tickets/${row.fsId}/time_entries`));
    const timeEntries = timeList || [];
    let csatResponse = null;
    if (row.hasCsat) {
      csatResponse = await this._read(client, `/tickets/${row.fsId}/csat_response`).catch((err) => (statusOf(err) === 404 ? null : Promise.reject(err)));
    }
    const doc = {
      archivedAt: new Date().toISOString(),
      source: 'freshservice',
      workspaceId: Number(row.workspaceId),
      ticketId: Number(row.id),
      fsId: Number(row.fsId),
      ticket: ticketFields,
      conversations,
      activities,
      activitiesTruncated,
      ...(act === null ? { activitiesUnavailable: true } : {}),
      timeEntries,
      ...(timeList === null ? { timeEntriesUnavailable: true } : {}),
      csatResponse,
    };
    const bytes = await this._upload((catchUp ? catchUpBlobNameFor : blobNameFor)(row.workspaceId, row.fsId), doc);
    return { gone: false, bytes, conversations: conversations.length, activities: activities.length, timeEntries: timeEntries.length, csat: csatResponse ? 1 : 0 };
  }

  // ---- the account, once ---------------------------------------------------

  async archiveAccount(client) {
    const summary = { archivedAt: new Date().toISOString(), lists: {}, errors: {} };
    const keep = {};
    let bytes = 0;
    for (const [name, path] of ACCOUNT_LISTS) {
      try {
        keep[name] = await this._pages(client, path, {}, MAX_LIST_PAGES);
        bytes += await this._upload(accountBlobName(name), keep[name]);
        summary.lists[name] = keep[name].length;
      } catch (err) {
        summary.errors[name] = statusOf(err) || String(err.message).slice(0, 120);
      }
    }
    // Each service catalog item's form.
    try {
      const items = [];
      for (const it of keep.service_catalog_items || []) items.push((await this._read(client, `/service_catalog/items/${it.display_id ?? it.id}`))?.service_item || it);
      bytes += await this._upload(accountBlobName('service_catalog_item_details'), items);
      summary.lists.service_catalog_item_details = items.length;
    } catch (err) { summary.errors.service_catalog_item_details = statusOf(err) || String(err.message).slice(0, 120); }
    // Custom objects (emergency responders and details, skills): each with its fields and every record.
    try {
      const objects = [];
      let records = 0;
      for (const o of (await this._read(client, '/objects'))?.custom_objects || []) {
        try {
          const object = (await this._read(client, `/objects/${o.id}`))?.custom_object || o;
          const rows = await this._paced(() => client.listCustomObjectRecords(o.id));
          records += rows.length;
          objects.push({ object, records: rows });
        } catch (err) { summary.errors[`custom_object_${o.id}`] = statusOf(err) || String(err.message).slice(0, 120); }
      }
      bytes += await this._upload(accountBlobName('custom_objects'), objects);
      Object.assign(summary.lists, { custom_objects: objects.length, custom_object_records: records });
    } catch (err) { summary.errors.custom_objects = statusOf(err) || String(err.message).slice(0, 120); }
    // The knowledge base: folders, every article in full, and its files and pictures.
    try {
      const folders = [];
      const articles = [];
      let files = 0;
      let filesFailed = 0;
      for (const cat of keep.solution_categories || []) {
        const fl = await this._pages(client, '/solutions/folders', { category_id: cat.id });
        folders.push(...fl);
        for (const f of fl) {
          for (const a of await this._pages(client, '/solutions/articles', { folder_id: f.id })) {
            const full = (await this._read(client, `/solutions/articles/${a.id}`))?.article || a;
            articles.push(full);
            const urls = [
              ...(full.attachments || []).map((x) => ({ url: x.attachment_url, name: `${x.id}-${x.name}` })),
              ...findPictures(full.description || '').map((p) => ({ url: p.url, name: `picture-${p.key}` })),
            ];
            for (const u of urls) {
              if (!u.url) continue;
              try {
                const file = await this._download(u.url);
                bytes += await this._uploadFile(`fs-archive/account/kb-files/article-${full.id}/${String(u.name).replace(/[^\w.\- ()]+/g, '_').slice(0, 150)}`, file.buffer, file.contentType);
                files += 1;
              } catch { filesFailed += 1; }
            }
          }
        }
      }
      bytes += await this._upload(accountBlobName('solution_folders'), folders);
      bytes += await this._upload(accountBlobName('solution_articles'), articles);
      Object.assign(summary.lists, { solution_folders: folders.length, solution_articles: articles.length, kb_files: files, kb_files_failed: filesFailed });
    } catch (err) { summary.errors.knowledge_base = statusOf(err) || String(err.message).slice(0, 120); }
    bytes += await this._upload(accountBlobName('_summary'), summary);
    return { ...summary, bytes };
  }

  // ---- the driver ----------------------------------------------------------

  async tick(now = new Date(), { force = false } = {}) {
    if (this.running) return { skipped: 'running' };
    if (!force && !isQuietHours(now)) return { skipped: 'working_hours' };
    if (!(await this._enabled())) return { skipped: 'disabled' };
    const attachments = await this._attachments();
    if (!attachments.isConfigured()) return { skipped: 'storage_not_configured' };
    const state = await this.state();
    if (!state) return { skipped: 'not_armed' };
    if (state.done) return { skipped: 'done' };
    const fi = await this._json(FINAL_IMPORT_KEY);
    if (fi && Array.isArray(fi.plan) && !fi.done) return { skipped: 'waiting_for_final_import' };

    this.running = true;
    try {
      if (!state.account?.done) {
        const client = await this._client(state.plan[0]?.workspaceId ?? 1);
        if (!client) return { skipped: 'not_configured' };
        if (shouldYield(this._limiterStats(client))) return { skipped: 'freshservice_busy' };
        const account = await this.archiveAccount(client);
        await this._save({ ...state, account: { done: true, at: account.archivedAt, lists: account.lists, errors: account.errors, bytes: account.bytes } });
        logger.info(`FS raw archive: account lists saved (${JSON.stringify(account.lists)})`);
        return { account: account.lists, errors: account.errors };
      }
      const item = state.plan[state.current];
      if (!item) {
        await this._save({ ...state, done: true, finishedAt: new Date().toISOString() });
        return { skipped: 'done' };
      }
      const client = await this._client(item.workspaceId);
      if (!client) return { skipped: 'not_configured' };
      if (shouldYield(this._limiterStats(client))) return { skipped: 'freshservice_busy' };

      const rows = await prisma.$queryRawUnsafe(TICKET_SQL, item.workspaceId, item.beforeId ?? 2147483647, TICKETS_PER_TICK, item.changedSince ?? null);
      if (!rows.length) {
        const plan = state.plan.map((p, i) => (i === state.current ? { ...p, done: true, finishedAt: new Date().toISOString() } : p));
        const last = state.current + 1 >= plan.length;
        await this._save({ ...state, plan, current: state.current + 1, done: last, ...(last ? { finishedAt: new Date().toISOString() } : {}) });
        logger.info(`FS raw archive: ws${item.workspaceId} finished (${JSON.stringify(item.totals)})${last ? ' — plan complete' : ''}`);
        return { finished: item.workspaceId, done: last };
      }
      const totals = { ...emptyTotals(), ...(item.totals || {}) };
      let cursor = item.beforeId;
      let yielded = false;
      // ARCHIVE_CONCURRENCY tickets at a time. The cursor only moves past tickets that are done in order:
      // a failure stops the batch there, and anything after it in the group is taken again next tick
      // (an overwrite of the same file, counted once).
      for (let i = 0; i < rows.length; i += ARCHIVE_CONCURRENCY) {
        if (cursor !== item.beforeId && shouldYield(this._limiterStats(client))) { yielded = true; break; }
        const group = rows.slice(i, i + ARCHIVE_CONCURRENCY);
        const results = await Promise.allSettled(group.map((row) => this.archiveTicket(row, client, { catchUp: !!item.changedSince })));
        let failed = false;
        for (let j = 0; j < group.length; j += 1) {
          const res = results[j];
          if (res.status === 'rejected') {
            // A FreshService or storage hiccup: stop here and take this ticket again next tick.
            totals.failed += 1;
            logger.warn(`FS raw archive: ticket ${group[j].id} (FS #${group[j].fsId}) failed, will retry: ${res.reason?.message}`);
            failed = true;
            break;
          }
          const r = res.value;
          totals.tickets += 1;
          if (r.gone) totals.gone += 1;
          else {
            totals.conversations += r.conversations;
            totals.activities += r.activities;
            totals.timeEntries += r.timeEntries;
            if (r.timeEntries) totals.ticketsWithTime += 1;
            totals.csat += r.csat;
            totals.bytes += r.bytes;
          }
          cursor = group[j].id;
        }
        if (failed) break;
      }
      const plan = state.plan.map((p, i) => (i === state.current ? { ...p, beforeId: cursor, totals } : p));
      await this._save({ ...state, plan });
      return { workspaceId: item.workspaceId, cursor, yielded, totals };
    } finally {
      this.running = false;
    }
  }

  /** Progress for the status route. */
  async status() {
    const state = await this.state();
    if (!state) return { armed: false };
    const left = {};
    for (const p of state.plan) {
      if (p.done) { left[p.workspaceId] = 0; continue; }
      const r = await prisma.$queryRawUnsafe(COUNT_SQL, p.workspaceId, p.beforeId ?? 2147483647, p.changedSince ?? null).catch(() => [{ n: null }]);
      left[p.workspaceId] = r[0]?.n ?? null;
    }
    return { armed: true, ...state, ticketsLeft: left, quietHoursNow: isQuietHours(), enabled: await this._enabled() };
  }
}

const fsRawArchiveService = new FsRawArchiveService();
export { FsRawArchiveService };
export default fsRawArchiveService;
