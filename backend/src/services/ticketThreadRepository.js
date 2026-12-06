import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { DatabaseError } from '../utils/errors.js';
import { isFsSystemConversation } from '../utils/fsSystemConversation.js';
import { isMirrorEcho } from '../utils/mirrorEcho.js';

/** Rows Ticket Pulse authored itself (live reply/note write). */
export const TP_AUTHORED_SOURCE = 'ticketpulse_user';

/**
 * Rows whose author Ticket Pulse knows better than FreshService: its own
 * writes, and replies that came in by e-mail and were written back to an
 * FS-born ticket. FreshService files those under the ticket requester's user,
 * so a Cc'd colleague's reply came back from sync as the requester's (QA,
 * 26 Oct 2026: a Cc'd colleague's reply showed as the requester's).
 */
export const TP_KNOWN_AUTHOR_SOURCES = new Set([TP_AUTHORED_SOURCE, 'email_inbound']);

export { isMirrorEcho };

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/**
 * Update data for an FS-ingested entry landing on a row Ticket Pulse wrote
 * itself (Phase DR2). Attribution + content fields are deliberately absent:
 * source / actorName / actorEmail / actorFreshserviceId / authorType /
 * eventType / incoming / isPrivate / visibility / bodyHtml / bodyText /
 * content stay exactly as the agent sent them. actorFreshserviceId is
 * attribution too: FS's `user_id` on a reply Ticket Pulse posted is the
 * API-key owner, and the detail page's actor resolver would render THAT
 * ("Ticket Pulse") over the stored agent name. FS-derived metadata still
 * refreshes (timestamp, conversation payload).
 */
export function preservedUpdateData(entry, existingRow) {
  const data = { syncedAt: new Date() };
  if (entry.occurredAt) data.occurredAt = entry.occurredAt;
  if (entry.title && !existingRow?.title) data.title = entry.title;
  // Local keys win on collision except the wire-level recipient lists, which
  // FS knows better (it addressed the email) — everything else the local
  // row carries (editHistory, idempotencyKey, subject) is kept.
  const localRaw = plainObject(existingRow?.rawPayload);
  const fsRaw = plainObject(entry.rawPayload);
  if (Object.keys(fsRaw).length || Object.keys(localRaw).length) {
    data.rawPayload = {
      ...fsRaw,
      ...localRaw,
      ...(Array.isArray(fsRaw.to_emails) && fsRaw.to_emails.length ? { to_emails: fsRaw.to_emails } : {}),
      ...(Array.isArray(fsRaw.cc_emails) && fsRaw.cc_emails.length ? { cc_emails: fsRaw.cc_emails } : {}),
    };
  }
  return data;
}

/**
 * CSAT survey responses ride the FS conversation feed as incoming entries
 * (RO-3). They are not a requester asking for help, so they must not reopen
 * a closed ticket. Heuristic on the FS payload + text — deliberately narrow.
 */
export function looksLikeSurveyResponse(entry) {
  if (!entry) return false;
  const raw = entry.rawPayload && typeof entry.rawPayload === 'object' ? entry.rawPayload : {};
  if (raw.survey_result !== undefined || raw.survey_response !== undefined || raw.csat !== undefined) return true;
  if (raw.tpSystemKind || isFsSystemConversation(entry)) return true;
  const text = [entry.title, entry.bodyText, entry.content]
    .map((v) => String(v || '')).join('\n').trim();
  return /\b(customer satisfaction survey|survey response|survey_result|rate (?:your|the) (?:experience|support)|how would you rate)\b/i.test(text.slice(0, 600));
}

// FS activity-feed lines that are not work on the ticket (30 Sep 2026): FS
// automations ("Ticket Workflow executed …", "Supervisor executed the rule
// Set Resolved Tickets to Closed") and FS's echo of changes Ticket Pulse made
// itself (those already bumped last_real_activity_at when they happened).
// Counting them put week-old tickets at the top of the Updated sort.
const AUTOMATION_ACTORS = new Set(['ticket workflow', 'supervisor', 'workflow automator', 'system', 'freshservice', 'orchestration', 'ticket pulse']);

export function countsAsRealActivity(entry) {
  // A line FreshService wrote itself in the conversation feed (survey
  // response submitted) is not work on the ticket either (QA 10-13 #5).
  if (entry?.rawPayload?.tpSystemKind) return false;
  if (!entry || entry.source !== 'freshservice_activity') return true;
  const actor = String(entry.actorName || '').trim().toLowerCase();
  if (AUTOMATION_ACTORS.has(actor)) return false;
  const text = String(entry.bodyText || entry.content || '').trim().toLowerCase();
  return !text.startsWith('executed ');
}

class TicketThreadRepository {
  /**
   * Workspace technicians matched by the batch's sender emails / FS user ids
   * (RO-3: an agent replying from Outlook is "incoming" to FS but not a
   * requester). Best-effort: a lookup failure treats nobody as an agent.
   */
  async _technicianKeys(entries) {
    const keys = { emails: new Set(), fsIds: new Set() };
    try {
      const workspaceIds = [...new Set(entries.map((e) => e.workspaceId).filter(Boolean))];
      const emails = [...new Set(entries.map((e) => String(e.actorEmail || '').trim().toLowerCase()).filter(Boolean))];
      const fsIds = [...new Set(entries
        .map((e) => e.actorFreshserviceId)
        .filter((v) => v !== null && v !== undefined)
        .map((v) => BigInt(v)))];
      if (!workspaceIds.length || (!emails.length && !fsIds.length)) return keys;
      const or = [];
      if (emails.length) or.push({ email: { in: emails, mode: 'insensitive' } });
      if (fsIds.length) or.push({ freshserviceId: { in: fsIds } });
      const techs = await prisma.technician.findMany({
        where: { workspaceId: { in: workspaceIds }, OR: or },
        select: { email: true, freshserviceId: true },
      });
      for (const t of techs || []) {
        if (t.email) keys.emails.add(String(t.email).trim().toLowerCase());
        if (t.freshserviceId !== null && t.freshserviceId !== undefined) keys.fsIds.add(String(t.freshserviceId));
      }
    } catch (error) {
      logger.warn('Technician lookup for reply attribution failed (treating senders as requesters)', { error: error.message });
    }
    return keys;
  }

  /**
   * Ids (of the tickets these entries belong to) that are Ticket Pulse-born. Their FreshService
   * record is only a copy: what is written on it is Ticket Pulse's own notes and replies, sent
   * there by the mirror. Never throws; a failed lookup returns an empty set (behaviour as before).
   */
  async _ticketPulseBornIds(entries) {
    const ids = [...new Set(entries.map((e) => Number(e?.ticketId)).filter((n) => Number.isInteger(n) && n > 0))];
    if (ids.length === 0) return new Set();
    const rows = await Promise.resolve()
      .then(() => prisma.ticket.findMany({ where: { id: { in: ids }, origin: 'ticketpulse' }, select: { id: true } }))
      .catch(() => []);
    return new Set((Array.isArray(rows) ? rows : []).map((r) => r.id));
  }

  /**
   * `silent` (FreshService exit A4 final import, 1 Dec 2026): history being copied in
   * fires nothing: no sentiment refresh, no "Requester replied" event (workflows,
   * webhooks, notifications, reopen) and no thread-pull hand-off. Rows and files are
   * stored exactly as on a normal sync.
   */
  async bulkUpsert(entries = [], { silent = false } = {}) {
    if (!Array.isArray(entries) || entries.length === 0) {
      return { upserted: 0 };
    }

    // 13 Oct 2026: a Ticket Pulse-born ticket's conversation lives here; the FreshService copy
    // only holds what the mirror wrote on it. The daily review's thread hydration read those
    // copies back and stored the mirror's own notes as new rows; from the day IT's mail became
    // Ticket Pulse-born that included "reply received by e-mail in Ticket Pulse", stored as a
    // NEW requester reply: seven "Requester replied" events at 18:08 PT and three closed tickets
    // reopened with no new mail. What is said on a copy comes back through the mirror reconcile
    // alone (mirrorService), which knows its own notes. So: a conversation row read from the copy
    // of a Ticket Pulse-born ticket is not stored, and no FreshService-sourced row on such a
    // ticket ever fires "Requester replied".
    const tpBornIds = await this._ticketPulseBornIds(entries);
    if (tpBornIds.size) {
      const kept = entries.filter((e) => !(tpBornIds.has(Number(e.ticketId)) && e.source === 'freshservice_conversation'));
      if (kept.length !== entries.length) {
        logger.debug(`Thread upsert: ${entries.length - kept.length} conversation row(s) read from the FreshService copy of a Ticket Pulse ticket were not stored`);
      }
      entries = kept;
      if (entries.length === 0) return { upserted: 0 };
    }

    let upserted = 0;
    // Track the newest REAL entry per ticket (has a body) so tickets carry an
    // honest last_real_activity_at even when FS's updated_at is noise.
    const latestRealByTicket = new Map();

    // Which of these rows already exist? Needed below to tell a NEW customer
    // reply (should re-classify requester sentiment) from a re-synced old one
    // (should not). Best-effort — a failed lookup only skips the refresh.
    // The same lookup also carries id + source + rawPayload so the update
    // branch below can tell a row Ticket Pulse authored itself
    // (source='ticketpulse_user' — the live reply/note write on an FS-born
    // ticket) from a plain FS-ingested one (Phase DR2).
    const keyed = entries.filter((e) => e.externalEntryId);
    let existingKeys = new Set();
    const existingRows = new Map(); // `${ticketId}:${externalEntryId}` -> { id, source, rawPayload }
    if (keyed.length) {
      try {
        const existing = await prisma.ticketThreadEntry.findMany({
          where: { OR: keyed.map((e) => ({ ticketId: e.ticketId, externalEntryId: e.externalEntryId })) },
          select: { id: true, ticketId: true, externalEntryId: true, source: true, rawPayload: true },
        });
        existingKeys = new Set(existing.map((r) => `${r.ticketId}:${r.externalEntryId}`));
        for (const r of existing) existingRows.set(`${r.ticketId}:${r.externalEntryId}`, r);
      } catch (error) {
        logger.warn('Thread entry pre-lookup failed (attribution guard degraded for this batch)', { error: error.message });
      }
    }

    const withAttachments = []; // { entryRowId, entry } for FS attachment ingest
    for (const entry of entries) {
      try {
        const existingRow = entry.externalEntryId
          ? existingRows.get(`${entry.ticketId}:${entry.externalEntryId}`)
          : null;
        let row;
        if (existingRow && TP_KNOWN_AUTHOR_SOURCES.has(existingRow.source)) {
          // Attribution preservation (Phase DR2, QA 08-28 #1): the row was
          // written by Ticket Pulse when the agent sent the reply — keep the
          // agent's name/email, the clean body and the TP source. Only
          // FS-derived metadata refreshes: the actor's FS id, the FS
          // timestamp, and the conversation payload (merged UNDER the local
          // rawPayload so recipients/editHistory/idempotency survive).
          row = await prisma.ticketThreadEntry.update({
            where: { id: existingRow.id },
            data: preservedUpdateData(entry, existingRow),
          });
        } else {
          row = await prisma.ticketThreadEntry.upsert({
            where: {
              ticketId_externalEntryId: {
                ticketId: entry.ticketId,
                externalEntryId: entry.externalEntryId,
              },
            },
            create: entry,
            update: {
              source: entry.source,
              eventType: entry.eventType,
              actorName: entry.actorName,
              actorEmail: entry.actorEmail,
              actorFreshserviceId: entry.actorFreshserviceId,
              incoming: entry.incoming,
              isPrivate: entry.isPrivate,
              visibility: entry.visibility,
              title: entry.title,
              content: entry.content,
              bodyHtml: entry.bodyHtml,
              bodyText: entry.bodyText,
              occurredAt: entry.occurredAt,
              syncedAt: new Date(),
              rawPayload: entry.rawPayload,
              // Only a system line states its author type here; ordinary FS
              // rows leave the stored value alone.
              ...(entry.authorType ? { authorType: entry.authorType } : {}),
            },
          });
        }
        upserted++;
        if (Array.isArray(entry.rawPayload?.attachments) && entry.rawPayload.attachments.length) {
          withAttachments.push({ entryRowId: row.id, entry });
        }
        if ((entry.bodyText || entry.bodyHtml || entry.content) && entry.occurredAt && countsAsRealActivity(entry)) {
          const at = new Date(entry.occurredAt);
          if (!Number.isNaN(at.getTime())) {
            const prev = latestRealByTicket.get(entry.ticketId);
            if (!prev || at > prev) latestRealByTicket.set(entry.ticketId, at);
          }
        }
      } catch (error) {
        logger.warn('Failed to upsert ticket thread entry', {
          ticketId: entry.ticketId,
          externalEntryId: entry.externalEntryId,
          error: error.message,
        });
      }
    }

    // FS conversation attachments ride the conversation payload — record them
    // (metadata only; bytes fetched on first download) against their thread
    // entry so they render inline in the conversation. Dedupe lives in the
    // ingest itself (unique blobName), so re-syncs are no-ops.
    if (withAttachments.length) {
      try {
        const { default: attachmentService } = await import('./attachmentService.js');
        for (const { entryRowId, entry } of withAttachments) {
          for (const att of entry.rawPayload.attachments) {
            await attachmentService.ingestFreshServiceAttachment({
              workspaceId: entry.workspaceId,
              ticketId: entry.ticketId,
              threadEntryId: entryRowId,
              fsAttachment: att,
            });
          }
        }
      } catch (error) {
        logger.warn('FS conversation attachment ingest failed (non-fatal)', { error: error.message });
      }
    }

    // FS-born tickets get requester replies via THIS sync path (there is no
    // mailbox-ingest event for them), so the sentiment chip never refreshed on
    // FS tickets (QA 07-08, #231930). Schedule a re-classification for tickets
    // that just gained a genuinely new, recent customer reply. The 24h recency
    // guard keeps historical preheats/backfills from burning AI calls, and the
    // service's own debounce coalesces multi-entry bursts.
    if (!silent) try {
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      const refreshTickets = new Map(); // ticketId -> workspaceId
      for (const entry of keyed) {
        if (entry.eventType !== 'customer_reply') continue;
        if (existingKeys.has(`${entry.ticketId}:${entry.externalEntryId}`)) continue;
        const at = entry.occurredAt ? new Date(entry.occurredAt).getTime() : 0;
        if (!at || at < cutoff) continue;
        refreshTickets.set(entry.ticketId, entry.workspaceId);
      }
      if (refreshTickets.size) {
        const { default: ticketSentimentService } = await import('./ticketSentimentService.js');
        for (const [ticketId, workspaceId] of refreshTickets) {
          ticketSentimentService.scheduleRefresh(ticketId, workspaceId);
        }
      }
    } catch { /* sentiment is an annotation, never a sync step */ }

    // RO-3: FS-born requester replies reach Ticket Pulse ONLY through this
    // path (the Graph mailbox ingest covers TP mail-in, the mirror reconcile
    // covers TP-born FS copies) — so this is where "Requester replied" fires
    // for them. New customer_reply rows only: not private, not a CSAT survey
    // response, not an agent replying from Outlook. Stable per-entry stamp =
    // externalEntryId, so a re-sync can never double-fire.
    if (!silent) try {
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      const candidates = keyed.filter((entry) => {
        if (entry.eventType !== 'customer_reply') return false;
        if (tpBornIds.has(Number(entry.ticketId))) return false; // a copy never speaks for the requester
        if (existingKeys.has(`${entry.ticketId}:${entry.externalEntryId}`)) return false;
        if (entry.isPrivate === true) return false;
        const at = entry.occurredAt ? new Date(entry.occurredAt).getTime() : 0;
        if (!at || at < cutoff) return false;
        return !looksLikeSurveyResponse(entry);
      });
      if (candidates.length) {
        const agentKeys = await this._technicianKeys(candidates);
        const { emitTicketEvent } = await import('./ticketLifecycleNotificationService.js');
        for (const entry of candidates) {
          const email = String(entry.actorEmail || '').trim().toLowerCase();
          const fsId = entry.actorFreshserviceId !== null && entry.actorFreshserviceId !== undefined
            ? String(entry.actorFreshserviceId) : null;
          const senderIsAgent = (email && agentKeys.emails.has(email)) || (fsId && agentKeys.fsIds.has(fsId));
          if (senderIsAgent) continue;
          Promise.resolve(emitTicketEvent('ticket.reply_received', entry.ticketId, {
            source: 'freshservice_sync',
            dedupeStamp: entry.externalEntryId,
            extra: {
              externalEntryId: entry.externalEntryId,
              // The reply facts (replyFacts.js) read `from` (mail intake's name) or `fromEmail`.
              from: entry.actorEmail || null,
              fromEmail: entry.actorEmail || null,
              fromName: entry.actorName || null,
              via: 'freshservice',
              senderIsAgent: false,
              isSurveyResponse: false,
            },
          })).catch((error) => {
            logger.warn('reply_received dispatch failed for FS-born reply (non-fatal)', {
              ticketId: entry.ticketId, externalEntryId: entry.externalEntryId, error: error.message,
            });
          });
        }
      }
    } catch (error) {
      logger.warn('reply_received evaluation failed for FS thread batch (non-fatal)', { error: error.message });
    }

    // FS thread gap (24 Sep 2026): the activity feed says "X added a private
    // note" within a minute, the conversation itself used to wait for someone
    // to open the ticket. A NEW note/reply/forward line queues a pull.
    if (!silent) try {
      const fresh = entries.filter((e) => e.source === 'freshservice_activity'
        && !(e.externalEntryId && existingKeys.has(`${e.ticketId}:${e.externalEntryId}`)));
      if (fresh.length) {
        const { default: fsThreadPullService } = await import('./fsThreadPullService.js');
        fsThreadPullService.noteActivityArrived(fresh);
      }
    } catch (error) {
      logger.warn('FS thread pull hand-off failed (non-fatal)', { error: error.message });
    }

    // GREATEST keeps re-syncs of old history from moving the timestamp back.
    for (const [ticketId, at] of latestRealByTicket) {
      try {
        await prisma.$executeRaw`
          UPDATE tickets
          SET last_real_activity_at = GREATEST(COALESCE(last_real_activity_at, 'epoch'::timestamp), ${at})
          WHERE id = ${ticketId}
        `;
      } catch (error) {
        logger.warn('Failed to bump last_real_activity_at from thread sync (non-fatal)', {
          ticketId, error: error.message,
        });
      }
    }

    return { upserted };
  }

  async listForTickets(ticketIds = [], { start = null, end = null, workspaceId = null } = {}) {
    if (!Array.isArray(ticketIds) || ticketIds.length === 0) {
      return [];
    }

    const where = {
      ticketId: { in: ticketIds },
    };

    // Optional defence-in-depth scoping: callers from a workspace context
    // (e.g. the daily review service) pass workspaceId so a cross-workspace
    // ticket id collision can never leak into their analysis input.
    if (workspaceId) {
      where.workspaceId = workspaceId;
    }

    if (start || end) {
      where.occurredAt = {};
      if (start) where.occurredAt.gte = start;
      if (end) where.occurredAt.lte = end;
    }

    try {
      return await prisma.ticketThreadEntry.findMany({
        where,
        orderBy: [
          { ticketId: 'asc' },
          { occurredAt: 'asc' },
        ],
      });
    } catch (error) {
      logger.error('Failed to fetch ticket thread entries', error);
      throw new DatabaseError('Failed to fetch ticket thread entries', error);
    }
  }

  /**
   * The ticket's thread, oldest first. `publicOnly` leaves private entries out
   * in the query; `newest` keeps the NEWEST `limit` entries (still returned
   * oldest first) instead of the oldest — the hand-over forward of a long
   * thread wants the latest messages (DS hand-over relay, Dec 2026).
   */
  async listForTicket(ticketId, { limit = 200, publicOnly = false, newest = false } = {}) {
    try {
      const where = publicOnly ? { ticketId, OR: [{ isPrivate: false }, { isPrivate: null }] } : { ticketId };
      if (newest) {
        const rows = await prisma.ticketThreadEntry.findMany({
          where,
          orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
          take: limit,
        });
        return (Array.isArray(rows) ? rows : []).reverse();
      }
      return await prisma.ticketThreadEntry.findMany({
        where,
        orderBy: { occurredAt: 'asc' },
        take: limit,
      });
    } catch (error) {
      logger.error('Failed to fetch ticket thread for ticket', { ticketId, error: error.message });
      throw new DatabaseError('Failed to fetch ticket thread entries', error);
    }
  }
}

export default new TicketThreadRepository();
