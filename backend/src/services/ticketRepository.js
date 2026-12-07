import logger from '../utils/logger.js';
import { getTodayRange } from '../utils/timezone.js';
import { DatabaseError, NotFoundError } from '../utils/errors.js';
import { TICKET_ORIGIN } from '../utils/ticketOrigin.js';
import { stripNulDeep } from '../utils/textEncoding.js';
import { handOverClearedOnReopen, terminalBaseByName } from '../utils/handOverMarker.js';
import prisma from './prisma.js';

// Wide columns the per-technician satisfaction lists never render.
const SATISFACTION_TICKET_OMIT = {
  description: true,
  descriptionText: true,
  priorityRationale: true,
  priorityEvidence: true,
  ticketTypeRationale: true,
  internalCategoryRationale: true,
  activitiesSyncError: true,
  mirrorError: true,
  resolutionNote: true,
  solutionNote: true,
  customFields: true,
};

/**
 * Repository for Ticket operations
 */
/**
 * Keys of an upsert update payload whose value differs from the stored row
 * (TU-3e no-op detection). `undefined` = "leave alone" and never counts;
 * Prisma atomic ops ({ increment }) always count; Dates compare by time,
 * BigInts by value, arrays/objects structurally.
 */
export function changedUpsertKeys(payload, existing) {
  const changed = [];
  for (const [key, next] of Object.entries(payload || {})) {
    if (next === undefined) continue;
    const prev = existing ? existing[key] : undefined;
    if (!upsertValuesEqual(prev, next)) changed.push(key);
  }
  return changed;
}

function upsertValuesEqual(prev, next) {
  if (next !== null && typeof next === 'object' && !Array.isArray(next) && !(next instanceof Date)) {
    return false; // atomic op such as { increment: 1 }
  }
  if (prev === next) return true;
  if ((prev === null || prev === undefined) && (next === null || next === undefined)) return true;
  if (prev === null || prev === undefined || next === null || next === undefined) return false;
  if (next instanceof Date || prev instanceof Date) {
    const a = new Date(prev).getTime();
    const b = new Date(next).getTime();
    return Number.isFinite(a) && Number.isFinite(b) && a === b;
  }
  if (typeof prev === 'bigint' || typeof next === 'bigint') return String(prev) === String(next);
  if (Array.isArray(prev) || Array.isArray(next)) return JSON.stringify(prev) === JSON.stringify(next);
  return false;
}

/**
 * Fields that only record that a background job looked at a ticket. Writing them
 * must never move tickets.updated_at (see updateByFreshserviceId). Prisma name -> column.
 */
const BOOKKEEPING_ONLY_FIELDS = Object.freeze({ csatCheckedAt: 'csat_checked_at' });

class TicketRepository {
  /**
   * Get all tickets created today (timezone-aware)
   * @param {string} timezone - Timezone for "today" calculation
   * @param {number|null} workspaceId - When set, restrict to this workspace
   * @returns {Promise<Array>} Array of tickets
   */
  async getAllToday(timezone = 'America/Vancouver', workspaceId = null) {
    try {
      const { start, end } = getTodayRange(timezone);

      const where = {
        createdAt: {
          gte: start,
          lte: end,
        },
      };
      if (workspaceId !== null) where.workspaceId = workspaceId;

      return await prisma.ticket.findMany({
        where,
        include: {
          assignedTech: true,
          requester: true,
        },
        orderBy: { createdAt: 'desc' },
      });
    } catch (error) {
      logger.error('Error fetching today\'s tickets:', error);
      throw new DatabaseError('Failed to fetch today\'s tickets', error);
    }
  }

  /**
   * Get all tickets assigned to a specific technician
   * @param {number} technicianId - Internal technician ID
   * @returns {Promise<Array>} Array of tickets
   */
  async getByTechnicianId(technicianId) {
    try {
      return await prisma.ticket.findMany({
        where: { assignedTechId: technicianId },
        include: {
          assignedTech: true,
          requester: true,
        },
        orderBy: { createdAt: 'desc' },
      });
    } catch (error) {
      logger.error(`Error fetching tickets for technician ${technicianId}:`, error);
      throw new DatabaseError(`Failed to fetch tickets for technician ${technicianId}`, error);
    }
  }

  /**
   * Get open tickets assigned to a specific technician
   * @param {number} technicianId - Internal technician ID
   * @returns {Promise<Array>} Array of open tickets
   */
  async getOpenByTechnicianId(technicianId) {
    try {
      return await prisma.ticket.findMany({
        where: {
          assignedTechId: technicianId,
          status: {
            in: ['Open', 'Pending', 'In Progress'],
          },
        },
        include: {
          assignedTech: true,
          requester: true,
        },
        orderBy: { createdAt: 'asc' },
      });
    } catch (error) {
      logger.error(`Error fetching open tickets for technician ${technicianId}:`, error);
      throw new DatabaseError(`Failed to fetch open tickets for technician ${technicianId}`, error);
    }
  }

  /**
   * Get ticket by FreshService ticket ID
   * @param {number} freshserviceTicketId - FreshService ticket ID
   * @returns {Promise<Object|null>} Ticket object or null
   */
  async getByFreshserviceId(freshserviceTicketId) {
    try {
      return await prisma.ticket.findUnique({
        where: { freshserviceTicketId: BigInt(freshserviceTicketId) },
        include: {
          assignedTech: true,
          requester: true,
        },
      });
    } catch (error) {
      logger.error(`Error fetching ticket ${freshserviceTicketId}:`, error);
      throw new DatabaseError(`Failed to fetch ticket ${freshserviceTicketId}`, error);
    }
  }

  /**
   * Batch fetch tickets by multiple FreshService ticket IDs
   * @param {Array<number>} freshserviceTicketIds - Array of FreshService ticket IDs
   * @returns {Promise<Array>} Array of tickets
   */
  async getByFreshserviceIds(freshserviceTicketIds) {
    try {
      return await prisma.ticket.findMany({
        where: {
          freshserviceTicketId: {
            in: freshserviceTicketIds.map(id => BigInt(id)),
          },
        },
        include: {
          assignedTech: true,
          requester: true,
        },
      });
    } catch (error) {
      logger.error(`Error batch fetching ${freshserviceTicketIds.length} tickets:`, error);
      throw new DatabaseError('Failed to batch fetch tickets', error);
    }
  }

  /**
   * Create a new ticket
   * @param {Object} data - Ticket data
   * @returns {Promise<Object>} Created ticket
   */
  async create(data) {
    try {
      return await prisma.ticket.create({
        data: {
          freshserviceTicketId: BigInt(data.freshserviceTicketId),
          subject: data.subject,
          status: data.status,
          priority: data.priority || 3,
          assignedTechId: data.assignedTechId || null,
          isSelfPicked: data.isSelfPicked || false,
          workspaceId: data.workspaceId || 1,
          createdAt: data.createdAt ? new Date(data.createdAt) : undefined,
          updatedAt: data.updatedAt ? new Date(data.updatedAt) : undefined,
        },
        include: {
          assignedTech: true,
          requester: true,
        },
      });
    } catch (error) {
      logger.error('Error creating ticket:', error);
      throw new DatabaseError('Failed to create ticket', error);
    }
  }

  /**
   * Update ticket data
   * @param {number} freshserviceTicketId - FreshService ticket ID
   * @param {Object} data - Updated ticket data
   * @returns {Promise<Object>} Updated ticket
   */
  async update(freshserviceTicketId, data) {
    try {
      const updateData = {};
      if (data.subject !== undefined) updateData.subject = data.subject;
      if (data.status !== undefined) updateData.status = data.status;
      if (data.priority !== undefined) updateData.priority = data.priority;
      if (data.assignedTechId !== undefined) updateData.assignedTechId = data.assignedTechId;
      if (data.isSelfPicked !== undefined) updateData.isSelfPicked = data.isSelfPicked;

      updateData.updatedAt = new Date();

      const existing = await prisma.ticket.findUnique({
        where: { freshserviceTicketId: BigInt(freshserviceTicketId) },
        select: { id: true, origin: true },
      });
      if (existing?.origin === TICKET_ORIGIN.TICKETPULSE) {
        logger.debug(`FS-keyed update skipped for TP-born ticket ${existing.id} (fs #${freshserviceTicketId})`);
        return await prisma.ticket.findUnique({
          where: { freshserviceTicketId: BigInt(freshserviceTicketId) },
          include: { assignedTech: true, requester: true },
        });
      }

      return await prisma.ticket.update({
        where: { freshserviceTicketId: BigInt(freshserviceTicketId) },
        data: updateData,
        include: {
          assignedTech: true,
          requester: true,
        },
      });
    } catch (error) {
      if (error.code === 'P2025') {
        throw new NotFoundError(`Ticket ${freshserviceTicketId} not found`);
      }
      logger.error(`Error updating ticket ${freshserviceTicketId}:`, error);
      throw new DatabaseError(`Failed to update ticket ${freshserviceTicketId}`, error);
    }
  }

  /**
   * Upsert ticket (create or update based on FreshService ticket ID)
   * @param {Object} data - Ticket data
   * @returns {Promise<Object>} Created or updated ticket
   */
  /**
   * Upsert one FreshService ticket, then (QA 10-22 #2) copy its FreshService
   * tags onto the Ticket Pulse tags when the payload carries them.
   */
  async upsert(rawData) {
    const row = await this._upsertRow(rawData);
    if (Array.isArray(rawData?.fsTags) && row?.id && row.origin === TICKET_ORIGIN.FRESHSERVICE) {
      try {
        const { reconcileFsTags, isFsTagSyncWorkspace } = await import('./fsTagSyncService.js');
        if (isFsTagSyncWorkspace(row.workspaceId)) await reconcileFsTags(row, rawData.fsTags);
      } catch (err) {
        logger.warn(`FS tags: ticket ${row.id} not synced: ${err.message}`);
      }
    }
    return row;
  }

  async _upsertRow(rawData) {
    try {
      // A NUL anywhere in FreshService's text fails the whole row in Postgres
      // (22021) — and a ticket that cannot be inserted silently never exists.
      const data = stripNulDeep(rawData);
      const updatePayload = {
        subject: data.subject,
        description: data.description,
        descriptionText: data.descriptionText,
        status: data.status,
        priority: data.priority || 3,
        assignedTechId: data.assignedTechId || null,
        isSelfPicked: data.isSelfPicked || false,
        assignedBy: data.assignedBy || null,
        requesterFreshserviceId: data.requesterId ? BigInt(data.requesterId) : null,
        assignedAt: data.assignedAt,
        resolvedAt: data.resolvedAt,
        closedAt: data.closedAt,
        dueBy: data.dueBy,
        frDueBy: data.frDueBy,
        source: data.source,
        category: data.category,
        subCategory: data.subCategory,
        ticketCategory: data.ticketCategory,
        ticketType: data.ticketType !== undefined ? data.ticketType : undefined,
        tpSkill: data.tpSkill,
        tpSubskill: data.tpSubskill,
        department: data.department,
        isEscalated: data.isEscalated,
        timeSpentMinutes: data.timeSpentMinutes,
        billableMinutes: data.billableMinutes,
        nonBillableMinutes: data.nonBillableMinutes,
        resolutionTimeSeconds: data.resolutionTimeSeconds,
        firstAssignedAt: data.firstAssignedAt,
        // Only ever set, never clear — FS stats can lag on partial payloads
        // and a null must not wipe an already-known first response (P4.1).
        firstPublicAgentReplyAt: data.firstPublicAgentReplyAt || undefined,
        isNoise: data.isNoise ?? undefined,
        noiseRuleMatched: data.noiseRuleMatched ?? undefined,
        groupId: data.groupId !== undefined ? data.groupId : undefined,
        rejectionCount: data.rejectionCount !== undefined ? data.rejectionCount : undefined,
        freshserviceUpdatedAt: data.freshserviceUpdatedAt || undefined,
        fsApprovalStatus: data.fsApprovalStatus !== undefined ? data.fsApprovalStatus : undefined,
        fsApprovalStatusName: data.fsApprovalStatusName !== undefined ? data.fsApprovalStatusName : undefined,
        toEmails: data.toEmails !== undefined ? data.toEmails : undefined,
        ccEmails: data.ccEmails !== undefined ? data.ccEmails : undefined,
        replyCcEmails: data.replyCcEmails !== undefined ? data.replyCcEmails : undefined,
        fwdEmails: data.fwdEmails !== undefined ? data.fwdEmails : undefined,
        lastIngestSource: data.lastIngestSource !== undefined ? data.lastIngestSource : undefined,
        lastIngestedAt: data.lastIngestedAt !== undefined ? data.lastIngestedAt : undefined,
        lastWebhookIngestedAt: data.lastWebhookIngestedAt !== undefined ? data.lastWebhookIngestedAt : undefined,
        webhookIngestCount: data.incrementWebhookIngestCount ? { increment: 1 } : undefined,
        activitiesSyncedAt: data.activitiesSyncedAt || undefined,
        activitiesSyncFreshserviceUpdatedAt: data.activitiesSyncFreshserviceUpdatedAt || undefined,
        activitiesSyncError: data.activitiesSyncError !== undefined ? data.activitiesSyncError : undefined,
        activitiesSyncErrorAt: data.activitiesSyncErrorAt !== undefined ? data.activitiesSyncErrorAt : undefined,
        // No explicit updatedAt (TU-3e): Prisma's @updatedAt stamps real
        // updates, and no-op re-syncs return early below without touching
        // the row — updated_at used to move on 8,861 tickets/day vs 325 with
        // real activity.
      };

      if (data.workspaceId !== undefined) {
        updatePayload.workspaceId = data.workspaceId;
      }

      const createPayload = {
        freshserviceTicketId: BigInt(data.freshserviceTicketId),
        subject: data.subject,
        fsApprovalStatus: data.fsApprovalStatus ?? null,
        fsApprovalStatusName: data.fsApprovalStatusName ?? null,
        description: data.description,
        descriptionText: data.descriptionText,
        status: data.status,
        priority: data.priority || 3,
        assignedTechId: data.assignedTechId || null,
        isSelfPicked: data.isSelfPicked || false,
        assignedBy: data.assignedBy || null,
        requesterFreshserviceId: data.requesterId ? BigInt(data.requesterId) : null,
        createdAt: data.createdAt ? new Date(data.createdAt) : undefined,
        assignedAt: data.assignedAt,
        resolvedAt: data.resolvedAt,
        closedAt: data.closedAt,
        dueBy: data.dueBy,
        frDueBy: data.frDueBy,
        source: data.source,
        category: data.category,
        subCategory: data.subCategory,
        ticketCategory: data.ticketCategory,
        ticketType: data.ticketType || null,
        tpSkill: data.tpSkill,
        tpSubskill: data.tpSubskill,
        department: data.department,
        isEscalated: data.isEscalated,
        timeSpentMinutes: data.timeSpentMinutes,
        billableMinutes: data.billableMinutes,
        nonBillableMinutes: data.nonBillableMinutes,
        resolutionTimeSeconds: data.resolutionTimeSeconds,
        firstAssignedAt: data.firstAssignedAt,
        firstPublicAgentReplyAt: data.firstPublicAgentReplyAt || null,
        isNoise: data.isNoise || false,
        noiseRuleMatched: data.noiseRuleMatched || null,
        groupId: data.groupId || null,
        rejectionCount: data.rejectionCount || 0,
        freshserviceUpdatedAt: data.freshserviceUpdatedAt || null,
        toEmails: data.toEmails || [],
        ccEmails: data.ccEmails || [],
        replyCcEmails: data.replyCcEmails || [],
        fwdEmails: data.fwdEmails || [],
        lastIngestSource: data.lastIngestSource || null,
        lastIngestedAt: data.lastIngestedAt || null,
        lastWebhookIngestedAt: data.lastWebhookIngestedAt || null,
        webhookIngestCount: data.incrementWebhookIngestCount ? 1 : 0,
        activitiesSyncedAt: data.activitiesSyncedAt || null,
        activitiesSyncFreshserviceUpdatedAt: data.activitiesSyncFreshserviceUpdatedAt || null,
        activitiesSyncError: data.activitiesSyncError || null,
        activitiesSyncErrorAt: data.activitiesSyncErrorAt || null,
        workspaceId: data.workspaceId || 1,
      };

      // Dual-origin guardrail: FS ingest may only overwrite FS-owned rows. TP-born
      // tickets keep Ticket Pulse as their source of truth even after the fallback
      // mirror assigns them a freshserviceTicketId; the origin filter on updateMany
      // makes that race-proof at the DB level.
      const fsId = BigInt(data.freshserviceTicketId);
      const ticketInclude = { assignedTech: true, requester: true };

      // Spam/Deleted protection (TU-3d): the FS LIST payload carries no
      // spam/deleted flags, so a row the reconcile flipped to Spam used to be
      // flipped back to Open by the next 1-min upsert — forever (956 identical
      // Open→Spam rows on 8 tickets). Only a payload that EXPLICITLY says
      // spam:false / deleted:false (a detail fetch) may downgrade such a row.
      const protectedStatuses = [];
      if (data.spam !== false) protectedStatuses.push('Spam');
      if (data.deleted !== false) protectedStatuses.push('Deleted');
      const guardedWhere = {
        freshserviceTicketId: fsId,
        origin: TICKET_ORIGIN.FRESHSERVICE,
        ...(protectedStatuses.length ? { status: { notIn: protectedStatuses } } : {}),
      };

      const existing = await prisma.ticket.findUnique({
        where: { freshserviceTicketId: fsId },
        include: ticketInclude,
      });
      if (existing) {
        if (existing.origin !== TICKET_ORIGIN.FRESHSERVICE) {
          // TP-born row wearing its mirror's FS id. Return it untouched.
          logger.debug(`FS ingest skipped for TP-born ticket ${existing.id} (fs #${fsId})`);
          return existing;
        }
        if (protectedStatuses.includes(String(existing.status))) {
          logger.debug(`FS ingest kept ${existing.status} on ticket ${existing.id} (fs #${fsId}) — payload carries no explicit ${existing.status.toLowerCase()}:false`);
          return existing;
        }
        // Reopened in FreshService after a hand-over: the team's ticket again
        // (DS hand-over, Nov 2026). Only when the status really moves back open.
        if (data.status !== undefined && data.status !== existing.status) {
          Object.assign(updatePayload, handOverClearedOnReopen(existing, {
            fromBase: terminalBaseByName(existing.status), toBase: terminalBaseByName(data.status), toStatus: data.status,
          }));
        }
        // No-op detection (TU-3e): a re-sync that changes nothing must not
        // write (and so must not bump updated_at).
        if (changedUpsertKeys(updatePayload, existing).length === 0) {
          return existing;
        }
        const updated = await prisma.ticket.updateMany({
          where: guardedWhere,
          data: updatePayload,
        });
        if (updated.count === 0) {
          // Raced into a protected state between the read and the write.
          return existing;
        }
        return await prisma.ticket.findUnique({
          where: { freshserviceTicketId: fsId },
          include: ticketInclude,
        });
      }

      try {
        return await prisma.ticket.create({
          data: createPayload,
          include: ticketInclude,
        });
      } catch (createError) {
        if (createError.code === 'P2002') {
          // Concurrent ingest created the row first — retry as a guarded update.
          await prisma.ticket.updateMany({
            where: guardedWhere,
            data: updatePayload,
          });
          return await prisma.ticket.findUnique({
            where: { freshserviceTicketId: fsId },
            include: ticketInclude,
          });
        }
        throw createError;
      }
    } catch (error) {
      logger.error('Error upserting ticket:', error);
      throw new DatabaseError('Failed to upsert ticket', error);
    }
  }

  /**
   * Get ticket count statistics
   * @param {string} timezone - Timezone for "today" calculation
   * @param {Date} date - Optional date to get stats for (defaults to today)
   * @param {number|null} workspaceId - When set, restrict to this workspace
   * @returns {Promise<Object>} Count statistics
   */
  async getStats(timezone = 'America/Vancouver', date = null, workspaceId = null) {
    try {
      const { start, end } = getTodayRange(timezone, date);

      const workspaceClause = workspaceId !== null ? { workspaceId } : {};

      const [totalToday, openToday, closedToday, selfPickedToday] = await Promise.all([
        prisma.ticket.count({
          where: {
            createdAt: { gte: start, lte: end },
            ...workspaceClause,
          },
        }),
        prisma.ticket.count({
          where: {
            createdAt: { gte: start, lte: end },
            status: { in: ['Open', 'Pending', 'In Progress'] },
            ...workspaceClause,
          },
        }),
        prisma.ticket.count({
          where: {
            createdAt: { gte: start, lte: end },
            status: { in: ['Resolved', 'Closed'] },
            ...workspaceClause,
          },
        }),
        prisma.ticket.count({
          where: {
            createdAt: { gte: start, lte: end },
            isSelfPicked: true,
            ...workspaceClause,
          },
        }),
      ]);

      return {
        totalToday,
        openToday,
        closedToday,
        selfPickedToday,
      };
    } catch (error) {
      logger.error('Error fetching ticket stats:', error);
      throw new DatabaseError('Failed to fetch ticket statistics', error);
    }
  }

  /**
   * Update ticket by FreshService ticket ID
   * @param {number} freshserviceTicketId - FreshService ticket ID
   * @param {Object} data - Data to update
   * @returns {Promise<Object>} Updated ticket
   */
  async updateByFreshserviceId(freshserviceTicketId, data) {
    try {
      // Bookkeeping only ("we looked at this ticket"): plain SQL, so tickets.updated_at
      // stays as it was (7 Dec 2026). Prisma stamps updated_at on updateMany too, and the
      // CSAT sweep's "checked" stamp made ~105,000 old FS-born tickets look changed to
      // API v1 readers (updatedFrom, sort=updatedAt); it also fed the sweep's own
      // "recently updated" pick, so the same tickets were re-checked every day.
      const keys = Object.keys(data || {});
      if (keys.length && keys.every((k) => BOOKKEEPING_ONLY_FIELDS[k])) {
        const sets = keys.map((k, i) => `${BOOKKEEPING_ONLY_FIELDS[k]} = $${i + 2}`).join(', ');
        const count = await prisma.$executeRawUnsafe(
          `UPDATE tickets SET ${sets} WHERE freshservice_ticket_id = $1 AND origin = '${TICKET_ORIGIN.FRESHSERVICE}'`,
          BigInt(freshserviceTicketId), ...keys.map((k) => data[k]),
        );
        return { count: Number(count) || 0 };
      }
      // A real change (a survey result arrived): the normal update, updated_at moves.
      // FS-derived maintenance (CSAT sweep etc.) — origin filter keeps it off
      // TP-born rows; count 0 (missing or TP-born) is a silent no-op.
      return await prisma.ticket.updateMany({
        where: {
          freshserviceTicketId: BigInt(freshserviceTicketId),
          origin: TICKET_ORIGIN.FRESHSERVICE,
        },
        data,
      });
    } catch (error) {
      logger.error(`Error updating ticket ${freshserviceTicketId}:`, error);
      throw new DatabaseError(`Failed to update ticket ${freshserviceTicketId}`, error);
    }
  }

  /**
   * Get recent closed/resolved tickets without CSAT responses
   * @param {Date} cutoffDate - Only get tickets closed/resolved after this date
   * @param {number|null} workspaceId - When set, restrict to this workspace
   * @returns {Promise<Array>} Array of tickets
   */
  /**
   * Get recent closed/resolved tickets without CSAT responses.
   *
   * Picks tickets in a smart order so we walk through the backlog instead of
   * re-checking the same 30 freshly-synced tickets every cycle:
   *  - Never-checked tickets first (csat_checked_at NULL)
   *  - Then oldest-checked-first
   *  - Skips tickets checked within the last `minRecheckHours` hours
   *
   * closedAt/resolvedAt are used when populated; updatedAt is the robust
   * fallback since those two fields are NULL for most historical tickets.
   *
   * @param {Date} cutoffDate - Only consider tickets with activity since this date
   * @param {number|null} workspaceId
   * @param {number} [limit] - Optional cap (default 500)
   * @param {number} [minRecheckHours=24] - Don't re-check a ticket within this window
   */
  async getRecentClosedWithoutCSAT(cutoffDate, workspaceId = null, limit = 500, minRecheckHours = 24) {
    try {
      const recheckCutoff = new Date(Date.now() - minRecheckHours * 3600 * 1000);
      const where = {
        origin: TICKET_ORIGIN.FRESHSERVICE, // CSAT lives in FS; TP-born tickets use TicketFeedback
        status: { in: ['Resolved', 'Closed'] },
        // "Recent" means recent in FreshService, never updated_at (7 Dec 2026): a history
        // import inserts old tickets with today's updated_at, and every check used to
        // stamp it again, so ~40,000 old Accounting tickets were re-checked every day.
        OR: [
          { closedAt: { gte: cutoffDate } },
          { resolvedAt: { gte: cutoffDate } },
          { freshserviceUpdatedAt: { gte: cutoffDate } },
        ],
        csatResponseId: null,
        // Either never checked, OR last checked more than minRecheckHours ago
        AND: [
          {
            OR: [
              { csatCheckedAt: null },
              { csatCheckedAt: { lt: recheckCutoff } },
            ],
          },
        ],
      };
      if (workspaceId !== null) where.workspaceId = workspaceId;

      return await prisma.ticket.findMany({
        where,
        select: {
          id: true,
          freshserviceTicketId: true,
          subject: true,
          status: true,
          closedAt: true,
          resolvedAt: true,
          updatedAt: true,
          csatCheckedAt: true,
        },
        // Priority:
        //  1. Never-checked tickets first (csatCheckedAt NULL)
        //  2. Within that bucket, NEWEST tickets first — CSAT surveys land
        //     within days/weeks of closure, so recent tickets are far more
        //     likely to have one waiting. (Previously we fell back to
        //     freshservice_ticket_id ASC which sorted oldest-first → recent
        //     tickets like #217324 at rank 12,000+ never got checked.)
        //  3. For already-checked, oldest-checked-first rotates the backlog.
        // Perf Phase 1: workspace_id = ? + csat_response_id IS NULL + exactly
        // this ORDER BY is the shape of tickets_csat_pending_idx (workspace_id,
        // csat_checked_at ASC NULLS FIRST, created_at DESC) WHERE csat_response_id
        // IS NULL — an ordered index walk that stops at `limit`, instead of
        // sorting every finished ticket. Keep the three in step.
        orderBy: [
          { csatCheckedAt: { sort: 'asc', nulls: 'first' } },
          { createdAt: 'desc' },
        ],
        take: limit,
      });
    } catch (error) {
      logger.error('Error fetching recent closed tickets without CSAT:', error);
      throw new DatabaseError('Failed to fetch recent closed tickets without CSAT', error);
    }
  }

  /**
   * Get all closed/resolved tickets without CSAT responses (for backfill)
   * @param {number} limit - Maximum number of tickets to return
   * @param {number|null} workspaceId - When set, restrict to this workspace
   * @returns {Promise<Array>} Array of tickets
   */
  async getAllClosedWithoutCSAT(limit = 1000, workspaceId = null) {
    try {
      const where = {
        status: { in: ['Resolved', 'Closed'] },
        csatResponseId: null, // No CSAT response yet
      };
      if (workspaceId !== null) where.workspaceId = workspaceId;

      return await prisma.ticket.findMany({
        where,
        select: {
          id: true,
          freshserviceTicketId: true,
          subject: true,
          status: true,
          closedAt: true,
          resolvedAt: true,
        },
        orderBy: [
          { freshserviceTicketId: 'desc' }, // Newest tickets first (higher ID = newer)
        ],
        take: limit,
      });
    } catch (error) {
      logger.error('Error fetching all closed tickets without CSAT:', error);
      throw new DatabaseError('Failed to fetch all closed tickets without CSAT', error);
    }
  }

  /**
   * Count closed/resolved tickets that have no CSAT response
   * @param {number|null} workspaceId - When set, restrict to this workspace
   * @returns {Promise<number>}
   */
  async getCSATPendingCount(workspaceId = null) {
    try {
      const where = {
        status: { in: ['Resolved', 'Closed'] },
        csatResponseId: null,
      };
      if (workspaceId !== null) where.workspaceId = workspaceId;

      return await prisma.ticket.count({
        where,
      });
    } catch (error) {
      logger.error('Error counting CSAT-pending tickets:', error);
      return 0;
    }
  }

  /**
   * Get all tickets with CSAT responses for a specific technician
   * @param {number} technicianId - Internal technician ID
   * @param {number} workspaceId - Workspace scope
   * @returns {Promise<Array>} Array of tickets with CSAT data
   */
  async getTicketsWithCSATByTechnician(technicianId, workspaceId) {
    try {
      return await prisma.ticket.findMany({
        where: {
          assignedTechId: technicianId,
          workspaceId,
          csatScore: { not: null }, // Has CSAT response
        },
        // Slim rows (QA 09-25): the satisfaction panel renders score, comment,
        // requester name and the ticket ref — no bodies, AI rationales or the
        // requester's profile/photo. csatFeedback stays (it IS the comment).
        include: {
          requester: { select: { id: true, name: true, email: true } },
        },
        omit: SATISFACTION_TICKET_OMIT,
        orderBy: [
          { csatScore: 'asc' }, // Lowest scores first (problem tickets)
          { csatSubmittedAt: 'desc' }, // Then by most recent
        ],
      });
    } catch (error) {
      logger.error(`Error fetching CSAT tickets for technician ${technicianId}:`, error);
      throw new DatabaseError(`Failed to fetch CSAT tickets for technician ${technicianId}`, error);
    }
  }

  /**
   * Get tickets with first-party feedback for a technician. Returns ticket objects
   * (with requester) each carrying a `feedback` sub-object { score, normalizedScore,
   * comment, submittedAt }.
   * @returns {Promise<Array>}
   */
  async getTicketsWithFeedbackByTechnician(technicianId, workspaceId) {
    try {
      const records = await prisma.ticketFeedback.findMany({
        where: { workspaceId, ticket: { assignedTechId: technicianId } },
        orderBy: [{ score: 'asc' }, { submittedAt: 'desc' }],
        include: {
          ticket: {
            include: { requester: { select: { id: true, name: true, email: true } } },
            omit: { ...SATISFACTION_TICKET_OMIT, csatFeedback: true },
          },
        },
      });
      return records.map((r) => ({
        ...r.ticket,
        feedback: {
          score: r.score,
          normalizedScore: r.normalizedScore,
          comment: r.comment,
          submittedAt: r.submittedAt,
        },
      }));
    } catch (error) {
      logger.error(`Error fetching feedback tickets for technician ${technicianId}:`, error);
      throw new DatabaseError(`Failed to fetch feedback tickets for technician ${technicianId}`, error);
    }
  }

  /**
   * Get CSAT statistics for a technician within a date range
   * @param {number} technicianId - Internal technician ID
   * @param {Date} startDate - Start of date range
   * @param {Date} endDate - End of date range
   * @returns {Promise<Object>} CSAT statistics
   */
  async getCSATStatsByTechnician(technicianId, startDate, endDate) {
    try {
      const tickets = await prisma.ticket.findMany({
        where: {
          assignedTechId: technicianId,
          csatScore: { not: null },
          csatSubmittedAt: {
            gte: startDate,
            lte: endDate,
          },
        },
        select: {
          csatScore: true,
          csatTotalScore: true,
        },
      });

      if (tickets.length === 0) {
        return {
          count: 0,
          average: null,
          total: 0,
        };
      }

      const totalScore = tickets.reduce((sum, t) => sum + (t.csatScore || 0), 0);
      const avgScore = totalScore / tickets.length;

      return {
        count: tickets.length,
        average: parseFloat(avgScore.toFixed(2)),
        total: tickets.length,
      };
    } catch (error) {
      logger.error(`Error fetching CSAT stats for technician ${technicianId}:`, error);
      throw new DatabaseError(`Failed to fetch CSAT stats for technician ${technicianId}`, error);
    }
  }

  /**
   * Clean up old tickets (optional utility for data management)
   * @param {number} daysToKeep - Number of days of ticket history to keep
   * @param {number|null} workspaceId - When set, restrict deletes to this workspace
   * @returns {Promise<number>} Number of tickets deleted
   */
  async cleanOldTickets(daysToKeep = 90, workspaceId = null) {
    try {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - daysToKeep);

      const where = {
        // TP-born tickets are the system of record — never bulk-delete them.
        origin: TICKET_ORIGIN.FRESHSERVICE,
        createdAt: { lt: cutoffDate },
        status: { in: ['Resolved', 'Closed'] },
      };
      if (workspaceId !== null) where.workspaceId = workspaceId;

      const result = await prisma.ticket.deleteMany({
        where,
      });

      logger.info(`Cleaned up ${result.count} old tickets`);
      return result.count;
    } catch (error) {
      logger.error('Error cleaning old tickets:', error);
      throw new DatabaseError('Failed to clean old tickets', error);
    }
  }

  /**
   * Per-workspace MAX(last_ingested_at) — the honest "when did ticket data
   * last arrive" signal for sync health (the 60s fast lane refreshes tickets
   * without writing sync_log rows, so completions alone under-report
   * freshness). One query; the LATERAL keeps each per-workspace MAX on the
   * (workspace_id, last_ingested_at DESC) index instead of a table scan.
   * @param {number[]} workspaceIds
   * @returns {Promise<Map<number, Date>>} workspaceId -> latest lastIngestedAt
   */
  async getMaxLastIngestedAt(workspaceIds = []) {
    try {
      if (!Array.isArray(workspaceIds) || workspaceIds.length === 0) return new Map();
      const rows = await prisma.$queryRaw`
        SELECT ws.id AS workspace_id, agg.max_ingested_at
        FROM unnest(${workspaceIds}::int[]) AS ws(id)
        LEFT JOIN LATERAL (
          SELECT MAX(t.last_ingested_at) AS max_ingested_at
          FROM tickets t
          WHERE t.workspace_id = ws.id
        ) agg ON TRUE
      `;
      return new Map(rows
        .filter((r) => r.max_ingested_at)
        .map((r) => [Number(r.workspace_id), r.max_ingested_at]));
    } catch (error) {
      logger.error('Error fetching per-workspace ingest freshness:', error);
      return new Map();
    }
  }
}

export default new TicketRepository();
