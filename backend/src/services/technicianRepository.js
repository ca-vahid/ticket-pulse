import prisma from './prisma.js';
import logger from '../utils/logger.js';
import statusService from './statusService.js';
import { DatabaseError, NotFoundError } from '../utils/errors.js';
import { technicianAccessChanged } from './accessCacheBus.js';

const ticketCategoryInclude = {
  requester: true,
  internalCategory: { select: { id: true, name: true } },
  internalSubcategory: { select: { id: true, name: true, parentId: true } },
};

// Heavy detail-only columns the dashboard never renders (full bodies, AI
// rationales, evidence JSON, sync bookkeeping). Omitting them keeps every other
// field intact for `...ticket` passthrough while cutting the row width — the
// dashboard hydrates the whole open/pending backlog per tech, so wide rows are
// the dominant cost for large-backlog workspaces (QA 07-23 #6). Prisma `omit`
// is GA in 5.16+.
const dashboardTicketOmit = {
  description: true,
  descriptionText: true,
  priorityRationale: true,
  priorityEvidence: true,
  ticketTypeRationale: true,
  internalCategoryRationale: true,
  csatFeedback: true,
  activitiesSyncError: true,
  mirrorError: true,
};

// Technician-detail variant (QA 09-25 slow agent page). Same idea as
// dashboardTicketOmit, but keeps `descriptionText` and `csatFeedback`: the
// agent page's export menu writes both columns (utils/exportUtils.js).
export const techDetailTicketOmit = {
  description: true,
  priorityRationale: true,
  priorityEvidence: true,
  ticketTypeRationale: true,
  internalCategoryRationale: true,
  activitiesSyncError: true,
  mirrorError: true,
};

// Requester fields the per-tech views actually render (transformTicket
// flattens name + email). Never the requester's photo or profile blob.
const slimRequesterSelect = { select: { id: true, name: true, email: true } };

const techDetailTicketInclude = {
  requester: slimRequesterSelect,
  internalCategory: { select: { id: true, name: true } },
  internalSubcategory: { select: { id: true, name: true, parentId: true } },
};

// DB window padding around a period. The in-memory calculators apply the
// exact timezone-aware boundaries; the query only needs a SUPERSET, so two
// days either side covers every timezone offset and DST edge.
const SCOPE_PAD_MS = 2 * 24 * 60 * 60 * 1000;

// Perf Phase 1 review fix: the agent tier caches "is an active technician here"
// for 30 s (workspaceRepository). A technician switched off clears it at once.
function forgetTechnicianAccess() {
  technicianAccessChanged();
}

/**
 * Build the ticket `where` for a period-scoped technician load. Mirrors every
 * filter the per-tech calculators run (statsCalculator.js):
 *  - assigned in the period (firstAssignedAt, or createdAt when never assigned)
 *  - currently open-like (open snapshot, parked count, historical daily view)
 *  - CSAT submitted in the period
 * Exported so the parity test can evaluate the same predicate in memory.
 */
export function buildTechnicianScopeWhere({ start, end, openStatuses, workspaceId = null, excludeNoise = false }) {
  const gte = new Date(new Date(start).getTime() - SCOPE_PAD_MS);
  const lte = new Date(new Date(end).getTime() + SCOPE_PAD_MS);
  const where = {
    OR: [
      { firstAssignedAt: { gte, lte } },
      { firstAssignedAt: null, createdAt: { gte, lte } },
      { status: { in: [...openStatuses] } },
      { csatSubmittedAt: { gte, lte } },
    ],
  };
  if (workspaceId) where.workspaceId = workspaceId;
  if (excludeNoise) where.isNoise = false;
  return where;
}

/**
 * Repository for Technician operations
 */
class TechnicianRepository {
  /**
   * Get all technicians (active and inactive)
   * @param {number|null} workspaceId
   * @param {object} options
   * @param {boolean} options.lite - If true, skip ticket/requester includes (for settings panels)
   * @returns {Promise<Array>} Array of all technicians
   */
  async getAll(workspaceId = null, { lite = false } = {}) {
    try {
      const where = workspaceId ? { workspaceId } : {};
      return await prisma.technician.findMany({
        where,
        include: lite ? undefined : {
          tickets: {
            include: ticketCategoryInclude,
          },
        },
        orderBy: { name: 'asc' },
      });
    } catch (error) {
      logger.error('Error fetching all technicians:', error);
      throw new DatabaseError('Failed to fetch all technicians', error);
    }
  }

  /**
   * Get all active technicians
   * @returns {Promise<Array>} Array of active technicians
   */
  async getAllActive(workspaceId = null, { lite = false } = {}) {
    try {
      const where = { isActive: true };
      if (workspaceId) where.workspaceId = workspaceId;

      // `lite` skips the (potentially enormous) per-technician tickets include —
      // callers that only need identity/schedule/location fields must pass it,
      // otherwise this loads every ticket for every tech (QA 07-21 #1/#2).
      return await prisma.technician.findMany({
        where,
        include: lite ? undefined : {
          tickets: {
            include: ticketCategoryInclude,
          },
        },
        orderBy: { name: 'asc' },
      });
    } catch (error) {
      logger.error('Error fetching active technicians:', error);
      throw new DatabaseError('Failed to fetch active technicians', error);
    }
  }

  /**
   * Get all active technicians with only the tickets relevant to a specific
   * date range.  Loads: (1) tickets assigned in [dateStart, dateEnd],
   * (2) currently Open/Pending tickets (for workload indicators),
   * (3) CSAT tickets submitted in the range.
   *
   * @param {Date} dateStart - Start of the date range (inclusive)
   * @param {Date} dateEnd   - End of the date range (inclusive)
   * @returns {Promise<Array>} Array of active technicians with scoped tickets
   */
  async getAllActiveScoped(dateStart, dateEnd, { excludeNoise = false, workspaceId = null } = {}) {
    try {
      const techWhere = { isActive: true };
      if (workspaceId) techWhere.workspaceId = workspaceId;

      // Open/Pending-BASE names from the workspace status registry (Phase 8b)
      // so tickets sitting in custom statuses still load as current workload.
      // Workspace-less calls can't resolve a registry — canonical fallback.
      const openNames = workspaceId
        ? await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending'])
        : ['Open', 'Pending'];

      const ticketWhere = {
        OR: [
          { firstAssignedAt: { gte: dateStart, lte: dateEnd } },
          { firstAssignedAt: null, createdAt: { gte: dateStart, lte: dateEnd } },
          { status: { in: openNames } },
          { csatSubmittedAt: { gte: dateStart, lte: dateEnd } },
        ],
      };

      // Scope tickets to the workspace explicitly so the open/pending scan can
      // use the (workspace_id, status) composite index instead of a broad
      // status-only scan across all workspaces (QA 07-23 #6).
      if (workspaceId) ticketWhere.workspaceId = workspaceId;

      if (excludeNoise) {
        ticketWhere.isNoise = false;
      }

      return await prisma.technician.findMany({
        where: techWhere,
        include: {
          tickets: {
            where: ticketWhere,
            include: ticketCategoryInclude,
            omit: dashboardTicketOmit,
          },
        },
        orderBy: { name: 'asc' },
      });
    } catch (error) {
      logger.error('Error fetching active technicians (scoped):', error);
      throw new DatabaseError('Failed to fetch active technicians (scoped)', error);
    }
  }

  /**
   * Get technician by internal ID
   * @param {number} id - Internal technician ID
   * @returns {Promise<Object|null>} Technician object or null
   */
  async getById(id, { excludeNoise = false } = {}) {
    try {
      const tech = await prisma.technician.findUnique({ where: { id } });
      if (!tech) return null;

      const ticketWhere = {};
      if (tech.workspaceId) ticketWhere.workspaceId = tech.workspaceId;
      if (excludeNoise) ticketWhere.isNoise = false;

      return await prisma.technician.findUnique({
        where: { id },
        include: {
          tickets: {
            where: Object.keys(ticketWhere).length > 0 ? ticketWhere : undefined,
            include: ticketCategoryInclude,
          },
        },
      });
    } catch (error) {
      logger.error(`Error fetching technician by ID ${id}:`, error);
      throw new DatabaseError(`Failed to fetch technician ${id}`, error);
    }
  }

  /**
   * Identity-only technician read (no tickets) — ownership checks and pages
   * that only need who the person is.
   * @param {number} id
   * @returns {Promise<Object|null>}
   */
  async getIdentityById(id) {
    try {
      return await prisma.technician.findUnique({
        where: { id },
        select: {
          id: true,
          name: true,
          email: true,
          photoUrl: true,
          timezone: true,
          location: true,
          workStartTime: true,
          workEndTime: true,
          isActive: true,
          workspaceId: true,
        },
      });
    } catch (error) {
      logger.error(`Error fetching technician identity ${id}:`, error);
      throw new DatabaseError(`Failed to fetch technician ${id}`, error);
    }
  }

  /**
   * Technician with ONLY the tickets a period view can touch (QA 09-25):
   * assigned in [start, end] (padded), currently open-like, or CSAT in range.
   * Replaces getById (every lifetime ticket, full width) on the agent page.
   * Heavy columns are omitted and the requester is id/name/email only.
   *
   * @param {number} id
   * @param {object} opts
   * @param {Date} opts.start - period start (any time inside the first day is fine)
   * @param {Date} opts.end - period end
   * @param {Iterable<string>} opts.openStatuses - the workspace's open-like status names
   * @param {boolean} [opts.excludeNoise]
   */
  async getByIdScoped(id, { start, end, openStatuses, excludeNoise = false }) {
    try {
      const tech = await prisma.technician.findUnique({ where: { id } });
      if (!tech) return null;
      const tickets = await prisma.ticket.findMany({
        where: {
          assignedTechId: id,
          ...buildTechnicianScopeWhere({
            start, end, openStatuses, workspaceId: tech.workspaceId, excludeNoise,
          }),
        },
        include: techDetailTicketInclude,
        omit: techDetailTicketOmit,
      });
      return { ...tech, tickets };
    } catch (error) {
      logger.error(`Error fetching scoped technician ${id}:`, error);
      throw new DatabaseError(`Failed to fetch technician ${id}`, error);
    }
  }

  /**
   * Get technician by FreshService ID
   * @param {number} freshserviceId - FreshService technician ID
   * @returns {Promise<Object|null>} Technician object or null
   */
  async getByFreshserviceId(freshserviceId, workspaceId = null) {
    try {
      if (workspaceId) {
        return await prisma.technician.findUnique({
          where: {
            freshserviceId_workspaceId: {
              freshserviceId: BigInt(freshserviceId),
              workspaceId,
            },
          },
          include: { tickets: true },
        });
      }
      return await prisma.technician.findFirst({
        where: { freshserviceId: BigInt(freshserviceId) },
        include: { tickets: true },
      });
    } catch (error) {
      logger.error(`Error fetching technician by FreshService ID ${freshserviceId}:`, error);
      throw new DatabaseError(`Failed to fetch technician ${freshserviceId}`, error);
    }
  }

  /**
   * Create a new technician
   * @param {Object} data - Technician data
   * @returns {Promise<Object>} Created technician
   */
  async create(data) {
    try {
      return await prisma.technician.create({
        data: {
          freshserviceId: BigInt(data.freshserviceId),
          name: data.name,
          email: data.email || null,
          timezone: data.timezone || 'America/Vancouver',
          isActive: data.isActive !== undefined ? data.isActive : true,
        },
      });
    } catch (error) {
      logger.error('Error creating technician:', error);
      throw new DatabaseError('Failed to create technician', error);
    }
  }

  /**
   * Create a LOCAL (non-FreshService) agent. No freshserviceId — assignable to
   * TP-born tickets only. Not touched by the FreshService agent sync.
   */
  async createLocalAgent(data) {
    try {
      return await prisma.technician.create({
        data: {
          origin: 'local',
          freshserviceId: null,
          workspaceId: data.workspaceId,
          name: data.name,
          email: data.email ? data.email.trim().toLowerCase() : null,
          timezone: data.timezone || 'America/Vancouver',
          location: data.location || null,
          photoUrl: data.photoUrl || null,
          isActive: true,
        },
      });
    } catch (error) {
      logger.error('Error creating local agent:', error);
      throw new DatabaseError('Failed to create local agent', error);
    }
  }

  /**
   * Update technician data
   * @param {number} id - Internal technician ID
   * @param {Object} data - Updated technician data
   * @returns {Promise<Object>} Updated technician
   */
  async update(id, data) {
    try {
      const updateData = {};
      if (data.name !== undefined) updateData.name = data.name;
      if (data.email !== undefined) updateData.email = data.email;
      if (data.timezone !== undefined) updateData.timezone = data.timezone;
      if (data.location !== undefined) updateData.location = data.location;
      if (data.isActive !== undefined) updateData.isActive = data.isActive;
      if (data.routingGuidance !== undefined) updateData.routingGuidance = data.routingGuidance;
      if (data.showOnMap !== undefined) updateData.showOnMap = data.showOnMap;
      if (data.isMapManager !== undefined) updateData.isMapManager = data.isMapManager;
      if (data.workStartTime !== undefined) updateData.workStartTime = data.workStartTime;
      if (data.workEndTime !== undefined) updateData.workEndTime = data.workEndTime;

      updateData.updatedAt = new Date();

      const updated = await prisma.technician.update({
        where: { id },
        data: updateData,
      });
      if (data.isActive === false || data.email !== undefined) forgetTechnicianAccess();
      return updated;
    } catch (error) {
      if (error.code === 'P2025') {
        throw new NotFoundError(`Technician with ID ${id} not found`);
      }
      logger.error(`Error updating technician ${id}:`, error);
      throw new DatabaseError(`Failed to update technician ${id}`, error);
    }
  }

  /**
   * Upsert technician (create or update based on FreshService ID)
   * @param {Object} data - Technician data
   * @returns {Promise<Object>} Created or updated technician
   */
  async upsert(data) {
    try {
      const updateData = {
        name: data.name,
        email: data.email || null,
        updatedAt: new Date(),
      };

      const createData = {
        freshserviceId: BigInt(data.freshserviceId),
        name: data.name,
        email: data.email || null,
        timezone: data.timezone || 'America/Vancouver',
        isActive: data.isActive !== undefined ? data.isActive : true,
      };

      // Location, timezone, showOnMap, and isMapManager are managed manually
      // These fields are NEVER updated during sync to preserve manual changes
      // Only set defaults for new technicians
      if (data.location) {
        createData.location = data.location;
      }
      // Note: updateData intentionally does NOT include location, timezone, showOnMap, or isMapManager

      // Log what we're upserting to debug location resets
      logger.debug(`Upserting technician ${data.email}`, {
        hasLocationInData: !!data.location,
        locationValue: data.location,
        updateDataKeys: Object.keys(updateData),
        createDataKeys: Object.keys(createData),
      });

      // workspaceId is required — used as part of the composite unique key
      const wsId = data.workspaceId || 1;
      createData.workspaceId = wsId;

      return await prisma.technician.upsert({
        where: {
          freshserviceId_workspaceId: {
            freshserviceId: BigInt(data.freshserviceId),
            workspaceId: wsId,
          },
        },
        update: updateData,
        create: createData,
      });
    } catch (error) {
      logger.error('Error upserting technician:', error);
      throw new DatabaseError('Failed to upsert technician', error);
    }
  }

  /**
   * Deactivate a technician
   * @param {number} id - Internal technician ID
   * @returns {Promise<Object>} Updated technician
   */
  async deactivate(id) {
    try {
      return await this.update(id, { isActive: false });
    } catch (error) {
      logger.error(`Error deactivating technician ${id}:`, error);
      throw error; // Re-throw to preserve error type
    }
  }

  /**
   * Deactivate technicians not in the specified workspace
   * @param {number|string} workspaceId - Workspace ID to keep active
   * @returns {Promise<number>} Number of deactivated technicians
   */
  async deactivateByWorkspace(workspaceId) {
    try {
      const result = await prisma.technician.updateMany({
        where: {
          workspaceId,
          isActive: true,
        },
        data: {
          isActive: false,
          updatedAt: new Date(),
        },
      });
      if (result.count) forgetTechnicianAccess();

      return result.count;
    } catch (error) {
      logger.error(`Error deactivating technicians in workspace ${workspaceId}:`, error);
      throw new DatabaseError('Failed to deactivate technicians by workspace', error);
    }
  }

  /**
   * Disable technicians that FreshService reports as deactivated (`active: false`).
   * FreshService keeps deactivated agents in /agents, so deactivateNotInList never
   * sees them, and upsert never writes isActive (it is also an admin switch here).
   * One way only: a FreshService re-activation never re-enables anyone, so a
   * person disabled in Ticket Pulse on purpose stays disabled. Returns the
   * technicians it disabled ({ id, name }).
   */
  async deactivateFsDeactivated(workspaceId, deactivatedFreshserviceIds) {
    if (!workspaceId || !deactivatedFreshserviceIds?.length) return [];
    try {
      const where = {
        workspaceId,
        isActive: true,
        origin: 'freshservice',
        freshserviceId: { in: deactivatedFreshserviceIds.map(id => BigInt(id)) },
      };
      const rows = await prisma.technician.findMany({ where, select: { id: true, name: true, email: true } });
      if (!rows.length) return [];
      await prisma.technician.updateMany({
        where: { ...where, id: { in: rows.map(r => r.id) } },
        data: { isActive: false, updatedAt: new Date() },
      });
      forgetTechnicianAccess();
      return rows;
    } catch (error) {
      logger.error(`Error disabling FreshService-deactivated technicians in workspace ${workspaceId}:`, error);
      throw new DatabaseError('Failed to disable FreshService-deactivated technicians', error);
    }
  }

  /**
   * FreshService exit (29 Dec 2026): once a workspace no longer uses FreshService, its
   * members are Ticket Pulse's own. Only `origin` changes, for active and disabled people
   * alike; freshserviceId stays (history and groups match on it). The caller checks that
   * FreshService is off. Returns the people changed ({ id, name }).
   */
  async makeMembersLocal(workspaceId) {
    const ws = Number(workspaceId);
    if (!Number.isInteger(ws) || ws <= 0) return [];
    const where = { workspaceId: ws, origin: 'freshservice' };
    const rows = await prisma.technician.findMany({ where, select: { id: true, name: true }, orderBy: { id: 'asc' } });
    if (!rows.length) return [];
    await prisma.technician.updateMany({ where: { ...where, id: { in: rows.map((r) => r.id) } }, data: { origin: 'local', updatedAt: new Date() } });
    forgetTechnicianAccess();
    return rows;
  }

  /**
   * FreshService switched back on: its sync owns the people it knows again, so everyone
   * with a FreshService id returns to origin 'freshservice'. Returns how many changed.
   */
  async returnMembersToFreshService(workspaceId) {
    const ws = Number(workspaceId);
    if (!Number.isInteger(ws) || ws <= 0) return 0;
    const { count } = await prisma.technician.updateMany({
      where: { workspaceId: ws, origin: 'local', freshserviceId: { not: null } },
      data: { origin: 'freshservice', updatedAt: new Date() },
    });
    if (count) forgetTechnicianAccess();
    return count;
  }

  /**
   * What a switched-off technician still holds, for the log line an admin acts
   * on: open tickets still assigned, approval-category manager seats, Availability
   * approval-group seats and pending ticket approvals waiting on them. Each read
   * is best-effort (a failed read counts as 0), so this never blocks the sync.
   */
  async looseEnds(tech, workspaceId) {
    const email = String(tech?.email || '').trim().toLowerCase();
    const count = (fn) => Promise.resolve().then(fn).then((n) => Number(n) || 0).catch(() => 0);
    const [openTickets, categoryManager, availabilityApprover, pendingApprovals] = await Promise.all([
      count(() => prisma.ticket.count({ where: { assignedTechId: tech.id, status: { notIn: ['Closed', 'Resolved', 'Deleted'] } } })),
      email ? count(() => prisma.approvalCategory.count({ where: { workspaceId, isActive: true, managerEmails: { has: email } } })) : 0,
      email ? count(() => prisma.avApprovalGroupApprover.count({ where: { email: { equals: email, mode: 'insensitive' } } })) : 0,
      email ? count(() => prisma.ticketApproval.count({ where: { approverEmail: { equals: email, mode: 'insensitive' }, status: 'pending' } })) : 0,
    ]);
    return { openTickets, categoryManager, availabilityApprover, pendingApprovals };
  }

  /**
   * Deactivate technicians in a workspace that are NOT in the given set of FreshService IDs.
   * Used during sync to mark agents that were removed from the FreshService workspace.
   */
  async deactivateNotInList(workspaceId, activeFreshserviceIds) {
    try {
      const result = await prisma.technician.updateMany({
        where: {
          workspaceId,
          isActive: true,
          origin: 'freshservice', // never deactivate local agents on FS sync
          freshserviceId: { notIn: activeFreshserviceIds.map(id => BigInt(id)) },
        },
        data: {
          isActive: false,
          updatedAt: new Date(),
        },
      });
      if (result.count) forgetTechnicianAccess();

      return result.count;
    } catch (error) {
      logger.error(`Error deactivating technicians not in list for workspace ${workspaceId}:`, error);
      throw new DatabaseError('Failed to deactivate technicians not in list', error);
    }
  }

  /**
   * Get technician count statistics
   * @returns {Promise<Object>} Count statistics
   */
  async getStats(workspaceId = null) {
    try {
      const baseWhere = workspaceId ? { workspaceId } : {};
      const total = await prisma.technician.count({ where: baseWhere });
      const active = await prisma.technician.count({
        where: { ...baseWhere, isActive: true },
      });

      return {
        total,
        active,
        inactive: total - active,
      };
    } catch (error) {
      logger.error('Error fetching technician stats:', error);
      throw new DatabaseError('Failed to fetch technician statistics', error);
    }
  }
}

export default new TechnicianRepository();
