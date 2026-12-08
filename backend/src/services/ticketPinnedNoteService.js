import prisma from './prisma.js';
import logger from '../utils/logger.js';
import settingsRepository from './settingsRepository.js';
import ticketActivityRepository from './ticketActivityRepository.js';
import { sseManager } from '../routes/sse.routes.js';
import { actorKindOf } from '../utils/actorKind.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from '../utils/errors.js';

/**
 * Pinned notes (QA 12-07 #1). An agent pins an internal note to the top of a
 * ticket, under the description, so the context everyone needs is not lost
 * further down the thread.
 *
 * Per workspace, Settings → Ticket Ops → Pinned notes: `{ enabled }` in
 * app_settings (`pinned_notes_ws<N>`, no migration), off until an admin saves
 * it on. A failed read counts as off.
 *
 * Storage: `ticket_pinned_cards` rows of kind 'note', payload
 * `{ entryId, pinnedBy, pinnedByName, pinnedAt }`. The table's unique key
 * (ticket, kind, workflow) has a NULL workflow here, which Postgres does not
 * treat as equal, so "one pin per note" and the limit are kept in code, inside
 * a transaction that locks the ticket row first. Unpin deletes the row (a
 * workflow card is dismissed instead because its workflow revives it).
 *
 * Privacy: the pinned body is an internal note. getTicket leaves 'note' rows
 * out of `pinnedCards` (the shape API v1 reads); only the internal
 * GET /api/tickets/:id adds `pinnedNotes` through listForTicket. That route
 * also serves the queue's peek preview (?reconcile=0), so the peek payload
 * carries them too, which is fine: the peek is agent-only and already shows
 * internal notes. Public token pages, e-mails and API v1 never read them.
 */

export const MAX_PINNED_NOTES = 5;
export const PINNED_NOTE_KIND = 'note';
const NOTE_EVENT_TYPES = new Set(['note', 'private_note']);
const CACHE_TTL_MS = 30 * 1000;
const cache = new Map(); // workspaceId -> { value, at }

export const settingKey = (workspaceId) => `pinned_notes_ws${Number(workspaceId) || 0}`;

export function defaultSettings() {
  return { enabled: false, changedBy: null, changedAt: null };
}

export function parseSettings(raw) {
  const out = defaultSettings();
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch { return out; }
  }
  if (!obj || typeof obj !== 'object') return out;
  if (typeof obj.enabled === 'boolean') out.enabled = obj.enabled;
  if (typeof obj.changedBy === 'string') out.changedBy = obj.changedBy.slice(0, 255);
  if (typeof obj.changedAt === 'string') out.changedAt = obj.changedAt;
  return out;
}

/**
 * An internal note: written as a note (in Ticket Pulse, or synced from
 * FreshService as 'private_note') and private. Replies, forwards and
 * requester messages never qualify.
 */
export function isPinnableNote(entry) {
  if (!entry || !NOTE_EVENT_TYPES.has(entry.eventType)) return false;
  if (entry.isPrivate === true) return true;
  return (entry.isPrivate === null || entry.isPrivate === undefined) && entry.eventType === 'private_note';
}

function isReadOnly(actor) {
  const admin = actor?.role === 'admin' || actor?.workspaceRole === 'admin';
  return !admin && (actor?.role === 'readonly' || actor?.workspaceRole === 'readonly');
}

function payloadEntryId(card) {
  const id = Number(card?.payload?.entryId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function parseEntryId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new ValidationError('entryId must be the id of a note on this ticket');
  return id;
}

class TicketPinnedNoteService {
  async getSettings(workspaceId) {
    const id = Number(workspaceId);
    if (!Number.isFinite(id) || id <= 0) return defaultSettings();
    const hit = cache.get(id);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return { ...hit.value };
    let value;
    try {
      value = parseSettings(await settingsRepository.get(settingKey(id)));
    } catch (err) {
      logger.warn(`pinnedNotes: settings read failed for workspace ${id} (treating as off): ${err.message}`);
      return defaultSettings();
    }
    cache.set(id, { value, at: Date.now() });
    return { ...value };
  }

  async isEnabled(workspaceId) {
    return (await this.getSettings(workspaceId)).enabled === true;
  }

  async setSettings(workspaceId, patch = {}, actor = null) {
    const id = Number(workspaceId);
    if (!Number.isFinite(id) || id <= 0) throw new Error('workspaceId is required');
    let current;
    try {
      current = parseSettings(await settingsRepository.get(settingKey(id)));
    } catch {
      current = defaultSettings();
    }
    const next = { ...current };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    next.changedBy = actor?.email || actor?.name || null;
    next.changedAt = new Date().toISOString();
    await settingsRepository.set(settingKey(id), JSON.stringify(next));
    cache.set(id, { value: next, at: Date.now() });
    return { ...next };
  }

  /** Test hook: forget cached switches. */
  _resetCache() {
    cache.clear();
  }

  /**
   * The pinned notes of a ticket for the internal ticket page, newest pin
   * first, rendered from the live entry: an edited note shows the edit, a
   * deleted note (or one that is no longer an internal note) is left out.
   * [] when the switch is off or anything fails; never throws.
   */
  async listForTicket(ticketId, workspaceId) {
    try {
      if (!(await this.isEnabled(workspaceId))) return [];
      const rows = await prisma.ticketPinnedCard.findMany({
        where: { ticketId: Number(ticketId), kind: PINNED_NOTE_KIND, dismissedAt: null },
        orderBy: { id: 'desc' },
        select: { id: true, payload: true, createdAt: true },
      });
      const ids = [...new Set((rows || []).map(payloadEntryId).filter(Boolean))];
      if (!ids.length) return [];
      const entries = await prisma.ticketThreadEntry.findMany({
        where: { id: { in: ids }, ticketId: Number(ticketId), workspaceId: Number(workspaceId) },
        select: {
          id: true, eventType: true, isPrivate: true, authorType: true,
          actorName: true, actorEmail: true, bodyHtml: true, bodyText: true, content: true,
          occurredAt: true, editedAt: true, editedBy: true,
        },
      });
      const byId = new Map((entries || []).map((e) => [e.id, e]));
      const out = [];
      const seen = new Set();
      for (const row of rows) {
        const entryId = payloadEntryId(row);
        const entry = entryId ? byId.get(entryId) : null;
        if (!entry || seen.has(entryId) || !isPinnableNote(entry)) continue;
        seen.add(entryId);
        const p = row.payload || {};
        out.push({
          id: row.id,
          entryId,
          bodyHtml: entry.bodyHtml || null,
          bodyText: entry.bodyText || entry.content || '',
          authorName: entry.actorName || null,
          authorEmail: entry.actorEmail || null,
          authorType: entry.authorType || null,
          occurredAt: entry.occurredAt,
          editedAt: entry.editedAt || null,
          editedBy: entry.editedBy || null,
          pinnedBy: typeof p.pinnedBy === 'string' ? p.pinnedBy : null,
          pinnedByName: typeof p.pinnedByName === 'string' ? p.pinnedByName : null,
          pinnedAt: typeof p.pinnedAt === 'string' ? p.pinnedAt : (row.createdAt ? new Date(row.createdAt).toISOString() : null),
        });
      }
      return out;
    } catch (err) {
      logger.warn(`pinnedNotes: list failed for ticket ${ticketId} (showing none): ${err.message}`);
      return [];
    }
  }

  async _gate(ticketId, workspaceId, rawEntryId, actor) {
    if (isReadOnly(actor)) {
      throw new AuthorizationError('Your access is read-only, so you cannot pin notes', 'read_only');
    }
    if (!(await this.isEnabled(workspaceId))) {
      throw new AuthorizationError('Pinned notes are switched off in this workspace. An admin can turn them on in Settings → Ticket Ops.', 'pinned_notes_off');
    }
    const ticket = await prisma.ticket.findFirst({
      where: { id: Number(ticketId), workspaceId: Number(workspaceId) },
      select: { id: true, workspaceId: true, origin: true, status: true, assignedTechId: true, nativeNumber: true, freshserviceTicketId: true },
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    const entryId = parseEntryId(rawEntryId);
    return { ticket, entryId };
  }

  /**
   * Pin an internal note. Idempotent (pinning a pinned note is a success);
   * 400 for anything that is not an internal note, 404 for a note of another
   * ticket, 409 past MAX_PINNED_NOTES. Audited as `note_pinned`.
   */
  async pin(ticketId, workspaceId, rawEntryId, actor = null) {
    const { ticket, entryId } = await this._gate(ticketId, workspaceId, rawEntryId, actor);
    const entry = await prisma.ticketThreadEntry.findFirst({
      where: { id: entryId, ticketId: ticket.id, workspaceId: Number(workspaceId) },
      select: { id: true, eventType: true, isPrivate: true },
    });
    if (!entry) throw new NotFoundError('Note not found on this ticket');
    if (!isPinnableNote(entry)) throw new ValidationError('Only internal notes can be pinned');

    const pinnedAt = new Date().toISOString();
    const result = await prisma.$transaction(async (tx) => {
      // One pin at a time per ticket, so two agents cannot both take the last slot.
      await tx.$queryRaw`SELECT id FROM tickets WHERE id = ${ticket.id} FOR UPDATE`;
      // dismissedAt: null — a stray dismissed row never blocks a pin or counts.
      const existing = await tx.ticketPinnedCard.findMany({
        where: { ticketId: ticket.id, kind: PINNED_NOTE_KIND, dismissedAt: null },
        select: { id: true, payload: true },
      });
      const already = existing.find((c) => payloadEntryId(c) === entryId);
      if (already) return { card: already, alreadyPinned: true };
      // Pins whose note was deleted no longer count (and are tidied away).
      const ids = existing.map(payloadEntryId).filter(Boolean);
      const live = ids.length
        ? new Set((await tx.ticketThreadEntry.findMany({ where: { id: { in: ids }, ticketId: ticket.id }, select: { id: true } })).map((e) => e.id))
        : new Set();
      const orphans = existing.filter((c) => !live.has(payloadEntryId(c))).map((c) => c.id);
      if (orphans.length) await tx.ticketPinnedCard.deleteMany({ where: { id: { in: orphans } } });
      if (live.size >= MAX_PINNED_NOTES) {
        throw new ConflictError(`A ticket can have up to ${MAX_PINNED_NOTES} pinned notes. Unpin one first.`);
      }
      const card = await tx.ticketPinnedCard.create({
        data: {
          ticketId: ticket.id,
          kind: PINNED_NOTE_KIND,
          payload: { entryId, pinnedBy: actor?.email || null, pinnedByName: actor?.name || actor?.email || null, pinnedAt },
        },
        select: { id: true, payload: true },
      });
      return { card, alreadyPinned: false, count: live.size + 1 };
    });

    if (!result.alreadyPinned) {
      await this._audit(ticket.id, 'note_pinned', actor, { entryId, pinnedCount: result.count });
      this._broadcast(workspaceId, ticket, { entryId, pinned: true });
    }
    return { pinned: true, entryId, cardId: result.card?.id ?? null, ...(result.alreadyPinned ? { alreadyPinned: true } : {}) };
  }

  /**
   * Unpin (delete the row). Idempotent: a note that is not pinned is a success.
   * Refused (403) while the switch is off too: the pins are only hidden then,
   * and come back as they were when an admin turns the switch on again.
   */
  async unpin(ticketId, workspaceId, rawEntryId, actor = null) {
    const { ticket, entryId } = await this._gate(ticketId, workspaceId, rawEntryId, actor);
    const rows = await prisma.ticketPinnedCard.findMany({
      where: { ticketId: ticket.id, kind: PINNED_NOTE_KIND, dismissedAt: null },
      select: { id: true, payload: true },
    });
    const mine = (rows || []).filter((c) => payloadEntryId(c) === entryId).map((c) => c.id);
    if (!mine.length) return { unpinned: true, entryId, alreadyUnpinned: true };
    await prisma.ticketPinnedCard.deleteMany({ where: { id: { in: mine }, ticketId: ticket.id } });
    await this._audit(ticket.id, 'note_unpinned', actor, { entryId });
    this._broadcast(workspaceId, ticket, { entryId, pinned: false });
    return { unpinned: true, entryId };
  }

  async _audit(ticketId, activityType, actor, details) {
    try {
      await ticketActivityRepository.create({
        ticketId,
        activityType,
        performedBy: actor?.name || actor?.email || 'Ticket Pulse',
        performedAt: new Date(),
        // No note text here: the activity feed reaches API keys that may not read private notes.
        details: { source: 'ticketpulse_native', actorEmail: actor?.email || null, actorKind: actorKindOf(actor), ...details },
      });
    } catch (err) {
      logger.warn(`pinnedNotes: audit write failed for ticket ${ticketId} (non-fatal): ${err.message}`);
    }
  }

  _broadcast(workspaceId, ticket, extra) {
    try {
      sseManager.broadcast('ticket-change', {
        action: 'pinned-note',
        workspaceId,
        ticketId: ticket.id,
        origin: ticket.origin,
        displayRef: ticketDisplayRef(ticket),
        status: ticket.status,
        assignedTechId: ticket.assignedTechId ?? null,
        ...extra,
      }, workspaceId);
    } catch (err) {
      logger.warn(`pinnedNotes: SSE broadcast failed for ticket ${ticket.id} (non-fatal): ${err.message}`);
    }
  }
}

const ticketPinnedNoteService = new TicketPinnedNoteService();
export default ticketPinnedNoteService;
