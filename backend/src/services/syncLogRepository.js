import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { DatabaseError, NotFoundError } from '../utils/errors.js';

/**
 * Repository for SyncLog operations
 */
class SyncLogRepository {
  /**
   * Create a new sync log entry
   * @param {Object} data - Sync log data
   * @returns {Promise<Object>} Created sync log
   */
  async createLog(data = {}) {
    try {
      return await prisma.syncLog.create({
        data: {
          syncType: data.syncType || 'full',
          status: data.status || 'started',
          recordsProcessed: (data.ticketsSynced || 0) + (data.techniciansSynced || 0),
          errorMessage: data.errorMessage || null,
          workspaceId: data.workspaceId || 1,
          startedAt: data.startedAt ? new Date(data.startedAt) : new Date(),
          completedAt: data.completedAt ? new Date(data.completedAt) : null,
        },
      });
    } catch (error) {
      logger.error('Error creating sync log:', error);
      throw new DatabaseError('Failed to create sync log', error);
    }
  }

  /**
   * Update an existing sync log
   * @param {number} id - Sync log ID
   * @param {Object} data - Updated sync log data
   * @returns {Promise<Object>} Updated sync log
   */
  async updateLog(id, data) {
    try {
      const updateData = {};

      if (data.status !== undefined) updateData.status = data.status;
      if (data.recordsProcessed !== undefined) updateData.recordsProcessed = data.recordsProcessed;
      if (data.errorMessage !== undefined) updateData.errorMessage = data.errorMessage;
      if (data.completedAt !== undefined) {
        updateData.completedAt = data.completedAt ? new Date(data.completedAt) : new Date();
      }

      return await prisma.syncLog.update({
        where: { id },
        data: updateData,
      });
    } catch (error) {
      if (error.code === 'P2025') {
        throw new NotFoundError(`Sync log with ID ${id} not found`);
      }
      logger.error(`Error updating sync log ${id}:`, error);
      throw new DatabaseError(`Failed to update sync log ${id}`, error);
    }
  }

  /**
   * Mark sync log as completed
   * @param {number} id - Sync log ID
   * @param {Object} summary - Sync summary data
   * @returns {Promise<Object>} Updated sync log
   */
  async completeLog(id, summary = {}) {
    try {
      const recordsProcessed = (summary.ticketsSynced || 0) + (summary.techniciansSynced || 0);
      return await this.updateLog(id, {
        status: 'completed',
        recordsProcessed,
        completedAt: new Date(),
      });
    } catch (error) {
      logger.error(`Error completing sync log ${id}:`, error);
      throw error; // Re-throw to preserve error type
    }
  }

  /**
   * Mark sync log as failed
   * @param {number} id - Sync log ID
   * @param {string} errorMessage - Error message
   * @returns {Promise<Object>} Updated sync log
   */
  async failLog(id, errorMessage) {
    try {
      return await this.updateLog(id, {
        status: 'failed',
        errorMessage,
        completedAt: new Date(),
      });
    } catch (error) {
      logger.error(`Error failing sync log ${id}:`, error);
      throw error; // Re-throw to preserve error type
    }
  }

  /**
   * Get the latest sync log
   * @returns {Promise<Object|null>} Latest sync log or null
   */
  async getLatest(workspaceId = null) {
    try {
      const where = workspaceId ? { workspaceId } : {};
      return await prisma.syncLog.findFirst({
        where,
        orderBy: { startedAt: 'desc' },
      });
    } catch (error) {
      logger.error('Error fetching latest sync log:', error);
      throw new DatabaseError('Failed to fetch latest sync log', error);
    }
  }

  async getLatestSuccessful(workspaceId = null) {
    try {
      // TICKET syncs only ('full'). Other scheduled jobs (vacation-tracker,
      // calendar-leave) also write completed rows here — on 2026-07-07 a
      // vacation-tracker row poisoned the incremental watermark after a sync
      // outage, so tickets created during the gap were never ingested.
      const where = { status: 'completed', syncType: 'full' };
      if (workspaceId) where.workspaceId = workspaceId;

      // Order by COMPLETION, not start: overlapping runs (watchdog takeover,
      // manual "Sync now" during a scheduled run) can finish out of order, and
      // the startedAt ordering returned an older completion — sync health then
      // reported a stale age for a workspace that had just completed a sync.
      return await prisma.syncLog.findFirst({
        where,
        orderBy: { completedAt: 'desc' },
      });
    } catch (error) {
      logger.error('Error fetching latest successful sync log:', error);
      throw new DatabaseError('Failed to fetch latest successful sync log', error);
    }
  }

  /**
   * Hygiene: mark 'started' rows that never completed (crashed or hung runs)
   * as failed, so outages are visible instead of showing eternal ghost runs.
   */
  async failStaleStarted(workspaceId, olderThanMs = 30 * 60 * 1000) {
    try {
      const cutoff = new Date(Date.now() - olderThanMs);
      const result = await prisma.syncLog.updateMany({
        where: { workspaceId, status: 'started', startedAt: { lt: cutoff } },
        data: { status: 'failed', errorMessage: 'Abandoned — run never completed (stale started row)', completedAt: new Date() },
      });
      if (result.count > 0) {
        logger.warn(`Marked ${result.count} stale 'started' sync log(s) as failed for workspace ${workspaceId}`);
      }
      return result.count;
    } catch (error) {
      logger.error('Error failing stale sync logs:', error);
      return 0;
    }
  }

  /**
   * Get sync logs within a date range
   * @param {Date} startDate - Start date
   * @param {Date} endDate - End date
   * @param {number} limit - Maximum number of logs to return
   * @returns {Promise<Array>} Array of sync logs
   */
  async getByDateRange(startDate, endDate, limit = 100) {
    try {
      return await prisma.syncLog.findMany({
        where: {
          startedAt: {
            gte: startDate,
            lte: endDate,
          },
        },
        orderBy: { startedAt: 'desc' },
        take: limit,
      });
    } catch (error) {
      logger.error('Error fetching sync logs by date range:', error);
      throw new DatabaseError('Failed to fetch sync logs by date range', error);
    }
  }

  /**
   * Get recent sync logs with pagination and filtering
   * @param {Object} options - Query options
   * @returns {Promise<{logs: Array, total: number}>}
   */
  async getRecent({ limit = 50, offset = 0, status = null, startDate = null, endDate = null, search = null, workspaceId = null } = {}) {
    try {
      const where = {};
      if (workspaceId) where.workspaceId = workspaceId;
      if (status) where.status = status;
      if (startDate || endDate) {
        where.startedAt = {};
        if (startDate) where.startedAt.gte = new Date(startDate);
        if (endDate) where.startedAt.lte = new Date(endDate);
      }
      if (search) {
        where.errorMessage = { contains: search, mode: 'insensitive' };
      }

      const [logs, total] = await Promise.all([
        prisma.syncLog.findMany({
          where,
          orderBy: { startedAt: 'desc' },
          take: limit,
          skip: offset,
        }),
        prisma.syncLog.count({ where }),
      ]);

      return { logs, total };
    } catch (error) {
      logger.error('Error fetching recent sync logs:', error);
      throw new DatabaseError('Failed to fetch recent sync logs', error);
    }
  }

  /**
   * Get sync statistics
   * @param {Date} startDate - Start date (optional)
   * @param {Date} endDate - End date (optional)
   * @returns {Promise<Object>} Sync statistics
   */
  async getStats(startDate = null, endDate = null, workspaceId = null) {
    try {
      const whereClause = {};
      if (workspaceId) whereClause.workspaceId = workspaceId;
      if (startDate || endDate) {
        whereClause.startedAt = {};
        if (startDate) whereClause.startedAt.gte = startDate;
        if (endDate) whereClause.startedAt.lte = endDate;
      }

      // Perf Phase 1: one grouped read (count + sum per status) instead of
      // four counts plus every completed row pulled into Node to add up.
      const groups = await prisma.syncLog.groupBy({
        by: ['status'],
        where: whereClause,
        _count: { _all: true },
        _sum: { recordsProcessed: true },
      });
      const byStatus = new Map(groups.map((g) => [g.status, g]));
      const countOf = (status) => byStatus.get(status)?._count?._all || 0;
      const total = groups.reduce((n, g) => n + (g._count?._all || 0), 0);
      const completed = countOf('completed');
      const failed = countOf('failed');
      const running = countOf('started');
      const totalRecordsProcessed = Number(byStatus.get('completed')?._sum?.recordsProcessed || 0);

      return {
        total,
        completed,
        failed,
        running,
        totalRecordsProcessed,
        successRate: total > 0 ? ((completed / total) * 100).toFixed(2) : '0.00',
      };
    } catch (error) {
      logger.error('Error fetching sync stats:', error);
      throw new DatabaseError('Failed to fetch sync statistics', error);
    }
  }

  /**
   * Clean up old sync logs
   * @param {number} daysToKeep - Number of days of logs to keep
   * @returns {Promise<number>} Number of logs deleted
   */
  async cleanOldLogs(daysToKeep = 30, { batchSize = 5000, maxBatches = 200, pauseMs = 200 } = {}) {
    try {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - daysToKeep);

      // Perf Phase 1: batched (id lists of `batchSize`, a short pause between)
      // so the first run over ~330k rows never holds one long transaction or
      // a pool connection for minutes. The next night finishes what is left.
      // Never delete the rows sync still reads, however old (a workspace whose
      // sync stopped for a month must resume where it left off):
      //  - the newest completed 'full' row per workspace by completedAt — the
      //    incremental-sync watermark (getLatestSuccessful);
      //  - the newest row of every syncType per workspace.
      const keepIds = await this._rowsToKeep();
      let deleted = 0;
      for (let i = 0; i < maxBatches; i += 1) {
        const rows = await prisma.syncLog.findMany({
          where: { startedAt: { lt: cutoffDate }, ...(keepIds.length ? { id: { notIn: keepIds } } : {}) },
          select: { id: true },
          orderBy: { id: 'asc' },
          take: batchSize,
        });
        if (!rows.length) break;
        const result = await prisma.syncLog.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
        deleted += result.count;
        if (rows.length < batchSize) break;
        if (pauseMs > 0) await new Promise((resolve) => { setTimeout(resolve, pauseMs); });
      }

      logger.info(`Cleaned up ${deleted} old sync logs (older than ${daysToKeep} days)`);
      return deleted;
    } catch (error) {
      logger.error('Error cleaning old sync logs:', error);
      throw new DatabaseError('Failed to clean old sync logs', error);
    }
  }

  /** Ids cleanOldLogs must keep: see the comment there. */
  async _rowsToKeep() {
    const [newestPerType, watermarks] = await Promise.all([
      prisma.syncLog.groupBy({ by: ['workspaceId', 'syncType'], _max: { id: true } }),
      prisma.syncLog.groupBy({
        by: ['workspaceId'],
        where: { status: 'completed', syncType: 'full', completedAt: { not: null } },
        _max: { completedAt: true },
      }),
    ]);
    const keep = new Set(newestPerType.map((g) => g._max?.id).filter((id) => id !== null && id !== undefined));
    const marks = watermarks.filter((g) => g._max?.completedAt);
    if (marks.length) {
      const rows = await prisma.syncLog.findMany({
        where: {
          status: 'completed',
          syncType: 'full',
          OR: marks.map((g) => ({ workspaceId: g.workspaceId, completedAt: g._max.completedAt })),
        },
        select: { id: true },
      });
      for (const r of rows) keep.add(r.id);
    }
    return [...keep];
  }

  /**
   * Compute the longest gap between consecutive completed syncs
   * @param {number} lookbackDays - How far back to analyze
   * @returns {Promise<{gapMinutes: number, gapStart: string|null, gapEnd: string|null}>}
   */
  async getLongestGap(lookbackDays = 7, workspaceId = null) {
    try {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - lookbackDays);

      const where = { status: 'completed', completedAt: { gte: cutoff } };
      if (workspaceId) where.workspaceId = workspaceId;

      const logs = await prisma.syncLog.findMany({
        where,
        orderBy: { completedAt: 'asc' },
        select: { completedAt: true, startedAt: true },
      });

      let maxGapMs = 0;
      let gapStart = null;
      let gapEnd = null;

      for (let i = 1; i < logs.length; i++) {
        const prev = new Date(logs[i - 1].completedAt).getTime();
        const curr = new Date(logs[i].startedAt).getTime();
        const gap = curr - prev;
        if (gap > maxGapMs) {
          maxGapMs = gap;
          gapStart = logs[i - 1].completedAt;
          gapEnd = logs[i].startedAt;
        }
      }

      return {
        gapMinutes: Math.round(maxGapMs / 60000),
        gapStart: gapStart?.toISOString() || null,
        gapEnd: gapEnd?.toISOString() || null,
      };
    } catch (error) {
      logger.error('Error computing longest sync gap:', error);
      return { gapMinutes: 0, gapStart: null, gapEnd: null };
    }
  }

  /**
   * When did the currently-running TICKET sync start, per workspace? One
   * grouped query over 'started' full-sync rows (sync health calls this on
   * every poll). A workspace with no in-flight run simply has no entry.
   * @param {number[]} workspaceIds
   * @returns {Promise<Map<number, Date>>} workspaceId -> latest running startedAt
   */
  async getRunningSince(workspaceIds = []) {
    try {
      if (!Array.isArray(workspaceIds) || workspaceIds.length === 0) return new Map();
      const groups = await prisma.syncLog.groupBy({
        by: ['workspaceId'],
        where: { status: 'started', syncType: 'full', workspaceId: { in: workspaceIds } },
        _max: { startedAt: true },
      });
      return new Map(groups
        .filter((g) => g._max.startedAt)
        .map((g) => [g.workspaceId, g._max.startedAt]));
    } catch (error) {
      logger.error('Error fetching running sync starts:', error);
      return new Map();
    }
  }
}

export default new SyncLogRepository();
