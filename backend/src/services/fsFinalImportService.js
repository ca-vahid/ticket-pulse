import prisma from './prisma.js';
import logger from '../utils/logger.js';
import settingsRepository from './settingsRepository.js';
import { isQuietHours } from '../utils/quietHours.js';
import { reconcileShouldYield } from '../utils/fsBackgroundPace.js';

/**
 * FreshService exit A4, part 1: the final import of conversations and files
 * (1 Dec 2026, Vahid: "a full backfill for IT, ensure attachments are carried
 * over, then Accounting"). FreshService ends on 30 Dec 2026; what is not in
 * Ticket Pulse by then is gone.
 *
 * For every FreshService-born ticket of the planned workspaces, newest first:
 *   1. read the ticket with its conversations from FreshService (GETs only);
 *   2. store the conversation entries and an attachment row for every file,
 *      on the ticket and on its replies and notes;
 *   3. copy every file into our blob storage, so it opens without FreshService.
 *
 * It reads FreshService even for a workspace switched Off (IT has been Off
 * since 1 Dec): reading is all it does. It never writes to FreshService, never
 * goes through the sync, the mirror or adoption, and fires nothing: no events,
 * workflows, webhooks, notifications, reopen or AI (the conversation upsert
 * runs silent).
 *
 * Left out, as for the earlier history work: deleted and spam tickets, noise,
 * and tickets adopted as Ticket Pulse-owned (their files were stored when they
 * were adopted).
 *
 * Pace: quiet hours only (20:00–05:59 PT weekdays, all weekend), one ticket at
 * a time, at most one FreshService call per MIN_GAP_MS, and it yields the
 * moment the shared limiter is busy (people waiting, a 429 pause, or 60% of the
 * account budget used in the last minute). Resumable: the plan and its cursor
 * live in app_settings `fs_final_import_state`; `fs_final_import_enabled=false`
 * pauses it; FS_FINAL_IMPORT_ENABLED=false keeps the driver from starting.
 */

const STATE_KEY = 'fs_final_import_state';
const ENABLED_KEY = 'fs_final_import_enabled';
const TICK_MS = 20 * 1000;
export const MIN_GAP_MS = process.env.NODE_ENV === 'test' ? 0 : 400;
export const TICKETS_PER_TICK = 25;
// FreshService returns at most this many conversations with include=conversations;
// a ticket at the limit gets its full list read separately.
export const INCLUDED_CONVERSATIONS = 10;
// Other background work queued on the shared limiter (a history backfill month, the
// thread sweep): let it drain first instead of waiting behind it and timing out.
export const LOW_QUEUE_YIELD = 100;

/** Yield to people, to a 429 pause, to 60% of the budget, or to a long queue of other background reads. */
export function shouldYield(stats) {
  if (reconcileShouldYield(stats)) return true;
  return Number(stats?.queueDepthByPriority?.low || 0) > LOW_QUEUE_YIELD;
}

const TICKET_SQL = `
  SELECT t.id, t.workspace_id AS "workspaceId", t.freshservice_ticket_id::text AS "fsId", t.freshservice_updated_at AS "fsUpdatedAt"
  FROM tickets t
  WHERE t.workspace_id = $1
    AND t.origin = 'freshservice'
    AND t.freshservice_ticket_id IS NOT NULL
    AND COALESCE(t.mirror_state, '') <> 'adopted'
    AND t.status NOT IN ('Deleted', 'Spam')
    -- scope 'noise' (7 Dec 2026): a later lap over the tickets marked noise, which the first lap skipped;
    -- the mark is not authoritative where auto-close is off, so an FS exit copies them too.
    AND (CASE WHEN $5 = 'noise' THEN t.is_noise IS TRUE ELSE t.is_noise IS NOT TRUE END)
    AND t.id < $2 AND t.id > $3
  ORDER BY t.id DESC
  LIMIT $4`;

const COUNT_SQL = `
  SELECT count(*)::int AS n
  FROM tickets t
  WHERE t.workspace_id = $1
    AND t.origin = 'freshservice'
    AND t.freshservice_ticket_id IS NOT NULL
    AND COALESCE(t.mirror_state, '') <> 'adopted'
    AND t.status NOT IN ('Deleted', 'Spam')
    AND (CASE WHEN $4 = 'noise' THEN t.is_noise IS TRUE ELSE t.is_noise IS NOT TRUE END)
    AND t.id < $2 AND t.id > $3`;

/** A plan item's scope: 'noise' (only tickets marked noise) or 'tickets' (the rest; the default). */
export const scopeOf = (item) => (item?.scope === 'noise' ? 'noise' : 'tickets');

const emptyTotals = () => ({ tickets: 0, entries: 0, fileRows: 0, filesStored: 0, filesAlready: 0, filesFailed: 0, bytes: 0, gone: 0, failed: 0 });

class FsFinalImportService {
  constructor() {
    this.timer = null;
    this.running = false;
    this._clients = new Map();
    this._lastCallAt = 0;
  }

  start() {
    if (this.timer) return;
    if (process.env.FS_FINAL_IMPORT_ENABLED === 'false') return;
    this.timer = setInterval(() => { this.tick().catch((err) => logger.warn(`FS final import tick failed (non-fatal): ${err.message}`)); }, TICK_MS);
    this.timer.unref?.();
    logger.info('FS final import driver started (quiet hours only; idle until a plan is armed)');
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ---- state -------------------------------------------------------------

  async state() {
    try {
      const raw = await settingsRepository.get(STATE_KEY);
      const s = raw ? JSON.parse(raw) : null;
      if (s && Array.isArray(s.plan)) return s;
    } catch { /* no plan */ }
    return null;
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
   * Arm a plan: workspaces in order, each walked from its newest ticket down.
   * `floorId` limits a later catch-up lap to tickets newer than an earlier lap.
   * An entry may be `{ workspaceId, scope: 'noise', floorId }`: scope 'noise' walks only the
   * tickets marked noise (the first lap skips them).
   */
  async arm(workspaceIds, { floorId = 0, note = null } = {}) {
    const plan = workspaceIds.map((entry) => {
      const o = entry && typeof entry === 'object' ? entry : { workspaceId: entry };
      return { workspaceId: Number(o.workspaceId), beforeId: null, floorId: Number(o.floorId ?? floorId) || 0, scope: scopeOf(o), done: false, totals: emptyTotals() };
    });
    const state = { plan, current: 0, done: false, armedAt: new Date().toISOString(), note };
    await this._save(state);
    return state;
  }

  // ---- FreshService ------------------------------------------------------

  /** A read client for the workspace that does not consult the Off switch (GETs only). */
  async _client(workspaceId) {
    if (this._clients.has(workspaceId)) return this._clients.get(workspaceId);
    const { createFreshServiceClient } = await import('../integrations/freshservice.js');
    const cfg = await settingsRepository.getFreshServiceConfigForWorkspace(workspaceId);
    if (!cfg?.domain || !cfg?.apiKey) return null;
    const client = createFreshServiceClient(cfg.domain, cfg.apiKey, { priority: 'low', source: 'fs-final-import', queueTimeoutMs: 120000 });
    this._clients.set(workspaceId, client);
    return client;
  }

  _limiterStats(client) {
    try { return client?.limiter?.getStats?.() || null; } catch { return null; }
  }

  async _paced(fn) {
    const wait = this._lastCallAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this._lastCallAt = Date.now();
    return fn();
  }

  /** The ticket (with its files) and all its conversations (with theirs). Null when FreshService no longer has it. */
  async _readTicket(client, fsId) {
    let detail;
    try {
      const res = await this._paced(() => client._fetchWithRetry(`/tickets/${fsId}?include=conversations`));
      detail = res?.data?.ticket || null;
    } catch (err) {
      const status = Number(err?.response?.status || err?.freshserviceStatus || err?.originalError?.response?.status);
      if (status === 404) return null;
      throw err;
    }
    if (!detail) return null;
    let conversations = Array.isArray(detail.conversations) ? detail.conversations : [];
    if (conversations.length >= INCLUDED_CONVERSATIONS) {
      conversations = await this._paced(() => client.fetchTicketConversations(Number(fsId)));
    }
    return { fsTicket: detail, conversations: conversations || [] };
  }

  // ---- one ticket --------------------------------------------------------

  async importTicket(row, client) {
    const out = { entries: 0, fileRows: 0, filesStored: 0, filesAlready: 0, filesFailed: 0, bytes: 0, gone: false };
    const read = await this._readTicket(client, row.fsId);
    if (!read) {
      out.gone = true;
      await this._markPulled(row.id, null);
      return out;
    }
    const { fsTicket, conversations } = read;
    const ticket = { id: row.id, workspaceId: row.workspaceId };

    // Conversation entries (their files become rows inside the upsert). Silent: history fires nothing.
    if (conversations.length) {
      const { transformTicketConversationEntries } = await import('../integrations/freshserviceTransformer.js');
      const { default: ticketThreadRepository } = await import('./ticketThreadRepository.js');
      const entries = transformTicketConversationEntries(conversations, { ticketId: row.id, workspaceId: row.workspaceId });
      if (entries.length) {
        const res = await ticketThreadRepository.bulkUpsert(entries, { silent: true });
        out.entries = res?.upserted || 0;
      }
    }

    // Files on the ticket itself, and any conversation file the upsert did not record.
    const { default: attachmentService } = await import('./attachmentService.js');
    out.fileRows = await attachmentService.ingestForFsTicket(ticket, { fsTicket, conversations });

    // Copy every file of this ticket into storage, with the fresh links this read returned.
    const urls = new Map();
    for (const a of (fsTicket.attachments || [])) if (a?.attachment_url) urls.set(Number(a.id), a.attachment_url);
    for (const c of conversations) for (const a of (c?.attachments || [])) if (a?.attachment_url) urls.set(Number(a.id), a.attachment_url);
    if (urls.size) {
      const stored = await attachmentService.storeFsFilesFromUrls(row.id, urls);
      out.filesStored = stored.stored;
      out.filesAlready = stored.alreadyStored;
      out.filesFailed = stored.failed;
      out.bytes = stored.bytes || 0;
    }

    await this._markPulled(row.id, row.fsUpdatedAt || null);
    return out;
  }

  /**
   * Mark the ticket's conversation as read. Plain SQL on purpose: a Prisma update
   * stamps tickets.updated_at (@updatedAt), and API v1 readers pulling "changed
   * since" (updatedFrom, sort=updatedAt) would see every imported old ticket as
   * freshly changed (API Dev, 1 Dec 2026). History leaves updated_at alone.
   */
  async _markPulled(ticketId, fsUpdatedAt) {
    await prisma.$executeRawUnsafe(
      'UPDATE tickets SET fs_thread_pulled_at = now(), conversations_sync_freshservice_updated_at = COALESCE($2::timestamptz, conversations_sync_freshservice_updated_at) WHERE id = $1',
      Number(ticketId), fsUpdatedAt ? new Date(fsUpdatedAt) : null,
    ).catch((err) => logger.warn(`FS final import: could not mark ticket ${ticketId} as read: ${err.message}`));
  }

  // ---- the driver ----------------------------------------------------------

  async tick(now = new Date(), { force = false } = {}) {
    if (this.running) return { skipped: 'running' };
    if (!force && !isQuietHours(now)) return { skipped: 'working_hours' };
    if (!(await this._enabled())) return { skipped: 'disabled' };
    const state = await this.state();
    if (!state) return { skipped: 'not_armed' };
    if (state.done) return { skipped: 'done' };
    const item = state.plan[state.current];
    if (!item) {
      await this._save({ ...state, done: true, finishedAt: new Date().toISOString() });
      return { skipped: 'done' };
    }

    this.running = true;
    try {
      const client = await this._client(item.workspaceId);
      if (!client) return { skipped: 'not_configured' };
      if (shouldYield(this._limiterStats(client))) return { skipped: 'freshservice_busy' };

      const beforeId = item.beforeId ?? 2147483647;
      const rows = await prisma.$queryRawUnsafe(TICKET_SQL, item.workspaceId, beforeId, item.floorId || 0, TICKETS_PER_TICK, scopeOf(item));
      if (!rows.length) {
        const plan = state.plan.map((p, i) => (i === state.current ? { ...p, done: true, finishedAt: new Date().toISOString() } : p));
        const last = state.current + 1 >= plan.length;
        await this._save({ ...state, plan, current: state.current + 1, done: last, ...(last ? { finishedAt: new Date().toISOString() } : {}) });
        logger.info(`FS final import: ws${item.workspaceId} finished (${JSON.stringify(item.totals)})${last ? ' — plan complete' : ''}`);
        return { finished: item.workspaceId, done: last };
      }

      const totals = { ...emptyTotals(), ...(item.totals || {}) };
      let cursor = item.beforeId;
      let yielded = false;
      for (const row of rows) {
        if (cursor !== item.beforeId && shouldYield(this._limiterStats(client))) { yielded = true; break; }
        try {
          const r = await this.importTicket(row, client);
          totals.tickets += 1;
          totals.entries += r.entries;
          totals.fileRows += r.fileRows;
          totals.filesStored += r.filesStored;
          totals.filesAlready += r.filesAlready;
          totals.filesFailed += r.filesFailed;
          totals.bytes += r.bytes;
          if (r.gone) totals.gone += 1;
          cursor = row.id;
        } catch (err) {
          // A FreshService hiccup: stop here and take this ticket again next tick.
          totals.failed += 1;
          logger.warn(`FS final import: ticket ${row.id} (FS #${row.fsId}) failed, will retry: ${err.message}`);
          break;
        }
      }
      const plan = state.plan.map((p, i) => (i === state.current ? { ...p, beforeId: cursor, totals } : p));
      await this._save({ ...state, plan });
      return { workspaceId: item.workspaceId, cursor, yielded, totals };
    } finally {
      this.running = false;
    }
  }

  /** Progress for the status route: the plan, and how many tickets each workspace has left. */
  async status() {
    const state = await this.state();
    if (!state) return { armed: false };
    const left = {};
    for (const p of state.plan) {
      if (p.done) { left[p.workspaceId] = 0; continue; }
      const r = await prisma.$queryRawUnsafe(COUNT_SQL, p.workspaceId, p.beforeId ?? 2147483647, p.floorId || 0, scopeOf(p)).catch(() => [{ n: null }]);
      left[p.workspaceId] = r[0]?.n ?? null;
    }
    return { armed: true, ...state, ticketsLeft: left, quietHoursNow: isQuietHours(), enabled: await this._enabled() };
  }
}

const fsFinalImportService = new FsFinalImportService();
export { FsFinalImportService };
export default fsFinalImportService;
