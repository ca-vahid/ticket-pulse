import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { requireAuth } from '../middleware/auth.js';
import technicianRepository from '../services/technicianRepository.js';
import ticketRepository from '../services/ticketRepository.js';
import prisma from '../services/prisma.js';
import { getTodayRange, formatDateInTimezone } from '../utils/timezone.js';
import logger from '../utils/logger.js';
import { isAutoHelpResolved } from '../utils/autoHelpMetrics.js';
import { assignerKind } from '../utils/assignerKind.js';
import { calculateWeeklyDashboard, calculateDailyDashboard, calculateTechnicianDetail, calculateTechnicianWeeklyStats, calculateTechnicianMonthlyStats, calculateMonthlyDashboard } from '../services/statsCalculator.js';
import { readCache } from '../services/dashboardReadCache.js';
import { computeDashboardAvoidance, computeWeeklyDashboardAvoidance, computeTechnicianAvoidanceDetail, computeTechnicianAvoidanceWeeklyDetail, computeTechnicianAvoidanceMonthlyDetail } from '../services/avoidanceAnalysisService.js';
import vtService from '../services/vacationTrackerService.js';
import settingsRepository from '../services/settingsRepository.js';
import statusService from '../services/statusService.js';
import { buildTicketCategoryAliases, getCategoryMode } from '../utils/ticketCategoryNormalizer.js';
import { getActivityCalendar } from '../services/activityCalendarService.js';

const router = express.Router();

// Protect all dashboard routes with authentication
router.use(requireAuth);

/**
 * Compute per-tech rejection counts for a workspace.
 *
 * Returns rolling windows (7d, 30d, lifetime) AND optionally a period-scoped
 * count for [periodStart, periodEnd] when both are provided. The period count
 * is what the dashboard's headline "Rej" badge uses when a specific date /
 * week / month is being viewed; the rolling windows feed the badge tooltip.
 */
async function getRejectionCounts(workspaceId, periodStart = null, periodEnd = null) {
  const now = new Date();
  const sevenDaysAgo = new Date(now);
  sevenDaysAgo.setDate(now.getDate() - 7);
  const thirtyDaysAgo = new Date(now);
  thirtyDaysAgo.setDate(now.getDate() - 30);

  try {
    const queries = [
      prisma.ticketAssignmentEpisode.groupBy({
        by: ['technicianId'],
        where: { workspaceId, endMethod: 'rejected', endedAt: { gte: sevenDaysAgo } },
        _count: true,
      }),
      prisma.ticketAssignmentEpisode.groupBy({
        by: ['technicianId'],
        where: { workspaceId, endMethod: 'rejected', endedAt: { gte: thirtyDaysAgo } },
        _count: true,
      }),
      prisma.ticketAssignmentEpisode.groupBy({
        by: ['technicianId'],
        where: { workspaceId, endMethod: 'rejected' },
        _count: true,
      }),
    ];
    if (periodStart && periodEnd) {
      queries.push(prisma.ticketAssignmentEpisode.groupBy({
        by: ['technicianId'],
        where: {
          workspaceId,
          endMethod: 'rejected',
          endedAt: { gte: periodStart, lte: periodEnd },
        },
        _count: true,
      }));
    }
    const results = await Promise.all(queries);
    const [r7, r30, rAll, rPeriod] = results;
    return {
      rej7d: Object.fromEntries(r7.map((r) => [r.technicianId, r._count])),
      rej30d: Object.fromEntries(r30.map((r) => [r.technicianId, r._count])),
      rejLifetime: Object.fromEntries(rAll.map((r) => [r.technicianId, r._count])),
      rejPeriod: rPeriod ? Object.fromEntries(rPeriod.map((r) => [r.technicianId, r._count])) : {},
    };
  } catch {
    return { rej7d: {}, rej30d: {}, rejLifetime: {}, rejPeriod: {} };
  }
}

/**
 * Transform ticket to flatten requester object for frontend
 * Frontend expects requesterName and requesterEmail as flat fields
 * @param {Object} ticket - Ticket with nested requester object
 * @returns {Object} Ticket with flattened requester fields
 */
/** The technician took it: a self-pick or a ticket they logged themselves. */
const tookItself = (ticket, techName, names) => {
  const kind = assignerKind(ticket, techName, names);
  return kind === 'self' || kind === 'logged';
};

const transformTicket = (ticket, workspaceId) => {
  if (!ticket) return ticket;

  const transformed = {
    ...ticket,
    requesterName: ticket.requester?.name || null,
    requesterEmail: ticket.requester?.email || null,
    ...buildTicketCategoryAliases(ticket, workspaceId),
  };

  // Remove the nested requester object to avoid confusion
  delete transformed.requester;

  return transformed;
};

// `?include=avoidance` opts a technician detail request into the coverage
// analysis. The agent page never renders it (Timeline Explorer has its own
// endpoint), and it loads every workspace ticket of the period (QA 09-25).
const wantsAvoidance = (req) => String(req.query.include || '')
  .split(',').map((s) => s.trim()).includes('avoidance');

const TIMELINE_EVENT_TYPES = [
  'self_picked',
  'coordinator_assigned',
  'rejected',
  'reassigned',
  'group_changed',
];

const forEachTimelineTicket = (technicians, callback) => {
  for (const tech of technicians || []) {
    for (const day of tech.avoidance?.days || []) {
      for (const listName of ['tickets', 'extendedTickets']) {
        for (const ticket of day[listName] || []) {
          callback(ticket, tech, day, listName);
        }
      }
    }
  }
};

async function enrichTimelineTicketsWithHistory(technicians, workspaceId) {
  const ticketIds = new Set();
  forEachTimelineTicket(technicians, (ticket) => {
    if (ticket?.id) ticketIds.add(ticket.id);
  });
  if (ticketIds.size === 0) return;

  const ids = [...ticketIds];
  const [episodes, activities] = await Promise.all([
    prisma.ticketAssignmentEpisode.findMany({
      where: { workspaceId, ticketId: { in: ids } },
      orderBy: { startedAt: 'asc' },
      // No photoUrl (perf Phase 2C): every episode used to carry the holder's
      // ~11 KB data URL; the web app fills avatars from /tickets/meta/photos.
      include: { technician: { select: { id: true, name: true } } },
    }),
    prisma.ticketActivity.findMany({
      where: {
        ticketId: { in: ids },
        activityType: { in: TIMELINE_EVENT_TYPES },
      },
      orderBy: { performedAt: 'asc' },
    }),
  ]);

  const episodesByTicket = new Map();
  for (const episode of episodes) {
    const arr = episodesByTicket.get(episode.ticketId) || [];
    arr.push({
      id: episode.id,
      techId: episode.technicianId,
      techName: episode.technician?.name || null,
      startedAt: episode.startedAt,
      endedAt: episode.endedAt,
      startMethod: episode.startMethod,
      startAssignedByName: episode.startAssignedByName,
      endMethod: episode.endMethod,
      endActorName: episode.endActorName,
    });
    episodesByTicket.set(episode.ticketId, arr);
  }

  const activitiesByTicket = new Map();
  for (const activity of activities) {
    const arr = activitiesByTicket.get(activity.ticketId) || [];
    arr.push({
      id: activity.id,
      type: activity.activityType,
      at: activity.performedAt,
      by: activity.performedBy,
      details: activity.details,
    });
    activitiesByTicket.set(activity.ticketId, arr);
  }

  forEachTimelineTicket(technicians, (ticket, tech) => {
    const ticketEpisodes = episodesByTicket.get(ticket.id) || [];
    const ticketActivities = activitiesByTicket.get(ticket.id) || [];
    const rejectedEpisodes = ticketEpisodes.filter((episode) => episode.endMethod === 'rejected');
    const lastRejected = rejectedEpisodes[rejectedEpisodes.length - 1] || null;
    const activeEpisode = ticketEpisodes.find((episode) => episode.endMethod === 'still_active')
      || ticketEpisodes.find((episode) => !episode.endedAt)
      || null;

    ticket.assignmentEpisodes = ticketEpisodes;
    ticket.assignmentEvents = ticketActivities;
    ticket.handoffCount = ticketEpisodes.length;
    ticket.wasRejected = rejectedEpisodes.length > 0;
    ticket.rejectionCount = ticket.rejectionCount || rejectedEpisodes.length;
    ticket.lastRejectedAt = lastRejected?.endedAt || null;
    ticket.lastRejectedByName = lastRejected?.endActorName || lastRejected?.techName || null;
    ticket.currentHolderName = activeEpisode?.techName || ticket.assignedTechName || null;
    ticket.currentHolderId = activeEpisode?.techId || ticket.assignedTechId || null;
    ticket.pickedByTech = ticket.pickedByTech || ticketEpisodes.some((episode) => episode.techId === tech.id);
  });
}

/**
 * GET /api/dashboard
 * Get complete dashboard data
 */
router.get(
  '/',
  readCache(10_000),
  asyncHandler(async (req, res) => {
    const timezone = req.query.timezone || 'America/Vancouver';
    const dateParam = req.query.date; // Format: YYYY-MM-DD
    const excludeNoise = req.query.excludeNoise === 'true';
    const isViewingToday = !dateParam; // Determine if we're viewing today vs historical date

    logger.debug(`Fetching dashboard data for timezone: ${timezone}, date: ${dateParam || 'today'}, excludeNoise: ${excludeNoise}`);

    // Get date range for filtering
    let todayStart, todayEnd;
    if (dateParam) {
      const [year, month, day] = dateParam.split('-').map(Number);
      const selectedDate = new Date(year, month - 1, day, 12, 0, 0);
      const result = getTodayRange(timezone, selectedDate);
      todayStart = result.start;
      todayEnd = result.end;
    } else {
      const result = getTodayRange(timezone);
      todayStart = result.start;
      todayEnd = result.end;
    }

    // Fetch active technicians, service account names and the workspace's
    // status registry (Phase 8b — resolved ONCE per request; the per-ticket
    // loops in statsCalculator test the resulting Sets synchronously).
    const [technicians, assignerNames, statusSets] = await Promise.all([
      technicianRepository.getAllActiveScoped(todayStart, todayEnd, { excludeNoise, workspaceId: req.workspaceId }),
      settingsRepository.getAssignerNames(req.workspaceId),
      statusService.baseStatusSets(req.workspaceId),
    ]);

    // Compute the date string for leave lookup
    const dashDateStr = dateParam || formatDateInTimezone(null, timezone);

    // Run stats calculation (sync), avoidance analysis, and leave info in parallel
    const [dashboardData, avoidanceMap, leaveInfoMap] = await Promise.all([
      Promise.resolve(calculateDailyDashboard(technicians, todayStart, todayEnd, isViewingToday, assignerNames, statusSets)),
      computeDashboardAvoidance(technicians, todayStart, todayEnd, req.workspaceId).catch(err => {
        logger.error('Avoidance analysis failed for daily dashboard:', err);
        return {};
      }),
      vtService.getLeaveInfoForDashboard(req.workspaceId, dashDateStr, dashDateStr).catch(err => {
        logger.debug('VT leave info not available:', err.message);
        return {};
      }),
    ]);

    // Fetch per-tech rejection counts: rolling windows (tooltip) + selected-day count (headline)
    const { rej7d, rej30d, rejLifetime, rejPeriod } =
      await getRejectionCounts(req.workspaceId, todayStart, todayEnd);

    // Transform tickets for frontend (flatten requester object)
    // Use ticketsToday for date-filtered view (tickets assigned on selected date)
    const techsWithTransformedTickets = dashboardData.technicians.map(tech => ({
      ...tech,
      tickets: (tech.ticketsToday || []).map((ticket) => transformTicket(ticket, req.workspaceId)),
      avoidance: avoidanceMap[tech.id] || null,
      leaveInfo: leaveInfoMap[tech.id] || {},
      // Period-scoped count for the headline number on the card
      rejectedThisPeriod: rejPeriod[tech.id] || 0,
      // Rolling windows for the tooltip + drill-down filter pills
      rejected7d: rej7d[tech.id] || 0,
      rejected30d: rej30d[tech.id] || 0,
      rejectedLifetime: rejLifetime[tech.id] || 0,
    }));

    // Remove intermediate arrays from response (we use tickets instead)
    techsWithTransformedTickets.forEach(tech => {
      delete tech.openTickets;
      delete tech.ticketsToday;
    });

    res.json({
      success: true,
      data: {
        technicians: techsWithTransformedTickets,
        statistics: dashboardData.statistics,
        categoryMode: getCategoryMode(req.workspaceId),
        serviceAccountNames: assignerNames.serviceAccountNames,
        automationAssignerNames: assignerNames.automationNames,
        timestamp: new Date().toISOString(),
      },
    });
  }),
);

/**
 * GET /api/dashboard/weekly-stats
 * Get daily ticket counts for a week
 * Query params:
 *   - date: Any date in the week (YYYY-MM-DD)
 *   - timezone: Timezone for date calculations
 */
router.get(
  '/weekly-stats',
  readCache(15_000),
  asyncHandler(async (req, res) => {
    const timezone = req.query.timezone || 'America/Vancouver';
    const dateParam = req.query.date || formatDateInTimezone(null, timezone);

    // Calculate Monday of the week
    const [year, month, day] = dateParam.split('-').map(Number);
    const selectedDate = new Date(year, month - 1, day, 12, 0, 0);
    const currentDay = (selectedDate.getDay() + 6) % 7; // Convert to Monday=0
    const monday = new Date(selectedDate);
    monday.setDate(selectedDate.getDate() - currentDay);

    // Calculate week range using timezone-aware boundaries
    const weekStartRange = getTodayRange(timezone, monday);
    const weekStart = weekStartRange.start;
    const fridayDate = new Date(monday);
    fridayDate.setDate(monday.getDate() + 6);
    const weekEndRange = getTodayRange(timezone, fridayDate);
    const weekEnd = weekEndRange.end;

    logger.debug(`Fetching weekly stats: ${weekStart.toISOString()} to ${weekEnd.toISOString()}`);

    const excludeNoise = req.query.excludeNoise === 'true';

    // Fetch all tickets in the week range (by either createdAt or firstAssignedAt)
    // This matches the statsCalculator logic exactly
    const weeklyTicketWhere = {
      OR: [
        { createdAt: { gte: weekStart, lte: weekEnd } },
        { firstAssignedAt: { gte: weekStart, lte: weekEnd } },
      ],
      workspaceId: req.workspaceId,
      assignedTech: { isActive: true },
    };
    if (excludeNoise) {
      weeklyTicketWhere.isNoise = false;
    }

    const tickets = await prisma.ticket.findMany({
      where: weeklyTicketWhere,
      select: {
        id: true,
        createdAt: true,
        firstAssignedAt: true,
      },
    });

    logger.debug(`Found ${tickets.length} tickets in week range`);

    const dailyCounts = [];

    // Count tickets for each day using firstAssignedAt with createdAt fallback
    // This matches statsCalculator.js logic exactly (lines 206-209)
    for (let i = 0; i < 7; i++) {
      const date = new Date(monday);
      date.setDate(monday.getDate() + i);
      date.setHours(12, 0, 0, 0);

      const result = getTodayRange(timezone, date);
      const { start, end } = result;

      // Use same logic as statsCalculator: prefer firstAssignedAt, fallback to createdAt
      const count = tickets.filter(ticket => {
        const assignDate = ticket.firstAssignedAt
          ? new Date(ticket.firstAssignedAt)
          : new Date(ticket.createdAt);
        return assignDate >= start && assignDate <= end;
      }).length;

      dailyCounts.push({
        date: formatDateInTimezone(date, timezone),
        count,
        dayOfWeek: i, // 0=Monday, 6=Sunday
      });
    }

    res.json({
      success: true,
      data: {
        dailyCounts,
        weekStart: dailyCounts[0].date,
        weekEnd: dailyCounts[6].date,
      },
    });
  }),
);

/**
 * GET /api/dashboard/weekly
 * Get weekly aggregated dashboard data for all technicians
 * Query params:
 *   - weekStart: Monday of the week (YYYY-MM-DD, optional - defaults to current week)
 *   - timezone: Timezone for date calculations (default: America/Vancouver)
 */
router.get(
  '/weekly',
  readCache(15_000),
  asyncHandler(async (req, res) => {
    const timezone = req.query.timezone || 'America/Vancouver';
    const weekStartParam = req.query.weekStart; // Format: YYYY-MM-DD

    const excludeNoise = req.query.excludeNoise === 'true';

    logger.debug(`Fetching weekly dashboard for timezone: ${timezone}, weekStart: ${weekStartParam || 'current week'}, excludeNoise: ${excludeNoise}`);

    // Calculate week start (Monday) and end (Sunday)
    let weekStartDate;
    if (weekStartParam) {
      // Use provided week start
      const [year, month, day] = weekStartParam.split('-').map(Number);
      weekStartDate = new Date(year, month - 1, day, 12, 0, 0);
    } else {
      // Calculate current week's Monday
      const now = new Date();
      const currentDay = (now.getDay() + 6) % 7; // Convert Sunday=0 to Monday=0
      weekStartDate = new Date(now);
      weekStartDate.setDate(now.getDate() - currentDay);
      weekStartDate.setHours(12, 0, 0, 0);
    }

    // Calculate week end (Sunday)
    const weekEndDate = new Date(weekStartDate);
    weekEndDate.setDate(weekStartDate.getDate() + 6);
    weekEndDate.setHours(12, 0, 0, 0);

    logger.debug(`Week range: ${formatDateInTimezone(weekStartDate, timezone)} to ${formatDateInTimezone(weekEndDate, timezone)}`);

    // Get timezone-aware UTC boundaries for the scoped query
    const weekStartRange = getTodayRange(timezone, weekStartDate);
    const weekEndRange = getTodayRange(timezone, weekEndDate);

    // Fetch active technicians, service account names and status registry in
    // parallel (statusSets resolved once per request — Phase 8b).
    const [technicians, assignerNames, statusSets] = await Promise.all([
      technicianRepository.getAllActiveScoped(weekStartRange.start, weekEndRange.end, { excludeNoise, workspaceId: req.workspaceId }),
      settingsRepository.getAssignerNames(req.workspaceId),
      statusService.baseStatusSets(req.workspaceId),
    ]);

    const weekStartStr = formatDateInTimezone(weekStartDate, timezone);
    const weekEndStr = formatDateInTimezone(weekEndDate, timezone);

    // Run stats calculation (sync), avoidance analysis, and leave info in parallel
    const [dashboardData, avoidanceMap, leaveInfoMap] = await Promise.all([
      Promise.resolve(calculateWeeklyDashboard(technicians, weekStartDate, weekEndDate, timezone, assignerNames, statusSets)),
      computeWeeklyDashboardAvoidance(technicians, weekStartDate, weekEndDate, timezone, req.workspaceId).catch(err => {
        logger.error('Avoidance analysis failed for weekly dashboard:', err);
        return {};
      }),
      vtService.getLeaveInfoForDashboard(req.workspaceId, weekStartStr, weekEndStr).catch(err => {
        logger.debug('VT leave info not available:', err.message);
        return {};
      }),
    ]);

    // Fetch per-tech rejection counts: rolling windows + selected-week count
    const { rej7d: w_rej7d, rej30d: w_rej30d, rejLifetime: w_rejLifetime, rejPeriod: w_rejPeriod } =
      await getRejectionCounts(req.workspaceId, weekStartRange.start, weekEndRange.end);

    // Transform technicians to include weeklyTickets array for frontend filtering
    const techsWithTickets = dashboardData.technicians.map(tech => ({
      ...tech,
      weeklyTickets: (tech.weeklyTickets || []).map((ticket) => transformTicket(ticket, req.workspaceId)),
      avoidance: avoidanceMap[tech.id] || null,
      leaveInfo: leaveInfoMap[tech.id] || {},
      rejectedThisPeriod: w_rejPeriod[tech.id] || 0,
      rejected7d: w_rej7d[tech.id] || 0,
      rejected30d: w_rej30d[tech.id] || 0,
      rejectedLifetime: w_rejLifetime[tech.id] || 0,
    }));

    res.json({
      success: true,
      data: {
        weekStart: formatDateInTimezone(weekStartDate, timezone),
        weekEnd: formatDateInTimezone(weekEndDate, timezone),
        technicians: techsWithTickets,
        statistics: dashboardData.statistics,
        categoryMode: getCategoryMode(req.workspaceId),
        serviceAccountNames: assignerNames.serviceAccountNames,
        automationAssignerNames: assignerNames.automationNames,
        timestamp: new Date().toISOString(),
      },
    });
  }),
);

/**
 * GET /api/dashboard/technician/:id
 * Get detailed technician data with optional date filtering
 */
router.get(
  '/technician/:id',
  readCache(10_000),
  asyncHandler(async (req, res) => {
    const techId = parseInt(req.params.id, 10);
    const timezone = req.query.timezone || 'America/Vancouver';
    const dateParam = req.query.date; // Format: YYYY-MM-DD
    const excludeNoise = req.query.excludeNoise === 'true';
    const isViewingToday = !dateParam;

    if (isNaN(techId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid technician ID',
      });
    }

    // Get date range for filtering (if viewing historical date)
    let todayStart, todayEnd;
    if (dateParam) {
      const [year, month, day] = dateParam.split('-').map(Number);
      const selectedDate = new Date(year, month - 1, day, 12, 0, 0);
      const result = getTodayRange(timezone, selectedDate);
      todayStart = result.start;
      todayEnd = result.end;
    } else {
      const result = getTodayRange(timezone);
      todayStart = result.start;
      todayEnd = result.end;
    }

    // statusSets: Phase 8b — resolved once per request so custom statuses
    // count under their base. Needed BEFORE the ticket load: the scoped query
    // pulls the open-like backlog by these names.
    const [statusSets, assignerNames] = await Promise.all([
      statusService.baseStatusSets(req.workspaceId),
      settingsRepository.getAssignerNames(req.workspaceId),
    ]);

    // Only the day's tickets + the open backlog (+ the day's CSAT) — not
    // every lifetime ticket (QA 09-25 slow agent page).
    const technician = await technicianRepository.getByIdScoped(techId, {
      start: todayStart, end: todayEnd, openStatuses: statusSets.openLike, excludeNoise,
    });

    if (!technician || technician.workspaceId !== req.workspaceId) {
      return res.status(404).json({ success: false, message: 'Technician not found' });
    }

    // Use statsCalculator for consistent calculations
    const technicianData = calculateTechnicianDetail(
      technician,
      todayStart,
      todayEnd,
      isViewingToday,
      assignerNames,
      statusSets,
    );

    // Compute avoidance analysis for this technician (opt-in, see wantsAvoidance)
    let avoidance = null;
    if (wantsAvoidance(req)) {
      try {
        avoidance = await computeTechnicianAvoidanceDetail(technician, todayStart, todayEnd, req.workspaceId, { excludeNoise });
      } catch (err) {
        logger.error(`Avoidance analysis failed for technician ${techId}:`, err);
      }
    }

    // Per-tech rejection counts — rolling windows for BouncedTab pills AND
    // a period-scoped count for the day the user is viewing (used by the
    // Bounced tab badge).
    const { rej7d, rej30d, rejLifetime, rejPeriod } =
      await getRejectionCounts(req.workspaceId, todayStart, todayEnd);

    // Transform tickets for frontend (flatten requester object)
    res.json({
      success: true,
      data: {
        ...technicianData,
        categoryMode: getCategoryMode(req.workspaceId),
        openTickets: technicianData.openTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        ticketsOnDate: technicianData.ticketsOnDate.map((ticket) => transformTicket(ticket, req.workspaceId)),
        closedTicketsOnDate: technicianData.closedTicketsOnDate.map((ticket) => transformTicket(ticket, req.workspaceId)),
        autoHelpResolvedTicketsOnDate: technicianData.autoHelpResolvedTicketsOnDate.map((ticket) => transformTicket(ticket, req.workspaceId)),
        selfPickedTickets: technicianData.selfPickedTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        assignedTickets: technicianData.assignedTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        selfPickedOpenTickets: technicianData.selfPickedOpenTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        assignedOpenTickets: technicianData.assignedOpenTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        avoidance,
        rejectedThisPeriod: rejPeriod[techId] || 0,
        rejected7d: rej7d[techId] || 0,
        rejected30d: rej30d[techId] || 0,
        rejectedLifetime: rejLifetime[techId] || 0,
      },
    });
  }),
);

/**
 * GET /api/dashboard/technician/:id/weekly
 * Get weekly stats for a specific technician
 * Query params:
 *   - weekStart: Monday of the week (YYYY-MM-DD, optional - defaults to current week)
 *   - timezone: Timezone for date calculations (default: America/Vancouver)
 */
router.get(
  '/technician/:id/weekly',
  readCache(15_000),
  asyncHandler(async (req, res) => {
    const techId = parseInt(req.params.id, 10);
    const timezone = req.query.timezone || 'America/Vancouver';
    const weekStartParam = req.query.weekStart;

    if (isNaN(techId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid technician ID',
      });
    }

    const excludeNoise = req.query.excludeNoise === 'true';

    logger.debug(`Fetching weekly stats for technician ${techId}, weekStart: ${weekStartParam || 'current week'}`);

    // Calculate week start (Monday) and end (Sunday)
    let weekStartDate;
    if (weekStartParam) {
      const [year, month, day] = weekStartParam.split('-').map(Number);
      weekStartDate = new Date(year, month - 1, day, 12, 0, 0);
    } else {
      const now = new Date();
      const currentDay = (now.getDay() + 6) % 7;
      weekStartDate = new Date(now);
      weekStartDate.setDate(now.getDate() - currentDay);
      weekStartDate.setHours(12, 0, 0, 0);
    }

    const weekEndDate = new Date(weekStartDate);
    weekEndDate.setDate(weekStartDate.getDate() + 6);
    weekEndDate.setHours(12, 0, 0, 0);

    logger.debug(`Week range for technician: ${formatDateInTimezone(weekStartDate, timezone)} to ${formatDateInTimezone(weekEndDate, timezone)}`);

    // statusSets: Phase 8b, once per request — resolved before the load so the
    // scoped query can pull the open-like backlog by name.
    const [statusSets, assignerNames] = await Promise.all([
      statusService.baseStatusSets(req.workspaceId),
      settingsRepository.getAssignerNames(req.workspaceId),
    ]);

    // The week's tickets + open backlog + the week's CSAT only (QA 09-25).
    const technician = await technicianRepository.getByIdScoped(techId, {
      start: weekStartDate, end: weekEndDate, openStatuses: statusSets.openLike, excludeNoise,
    });

    if (!technician || technician.workspaceId !== req.workspaceId) {
      return res.status(404).json({ success: false, message: 'Technician not found' });
    }

    // Use statsCalculator for weekly stats
    const weeklyStats = calculateTechnicianWeeklyStats(
      technician,
      weekStartDate,
      weekEndDate,
      timezone,
      assignerNames,
      statusSets,
    );

    // Get tickets assigned during the week for display (timezone-aware boundaries)
    const weekStartRange = getTodayRange(timezone, weekStartDate);
    const weekEndRange = getTodayRange(timezone, weekEndDate);
    const weeklyTickets = technician.tickets.filter(ticket => {
      const assignDate = ticket.firstAssignedAt
        ? new Date(ticket.firstAssignedAt)
        : new Date(ticket.createdAt);
      return assignDate >= weekStartRange.start && assignDate <= weekEndRange.end;
    });

    // Categorize weekly tickets. Self includes their own logged tickets (the
    // row badge tells them apart).
    const selfPickedTickets = weeklyTickets.filter((ticket) => tookItself(ticket, technician.name, assignerNames));

    const assignedTickets = weeklyTickets.filter((ticket) => !tookItself(ticket, technician.name, assignerNames));

    // Closed tickets = tickets ASSIGNED during the week that are now closed
    // Note: Filter by assignment date + status (not close date) because closedAt/resolvedAt may be null
    // Auto-help resolutions are not the agent's closes (utils/autoHelpMetrics.js):
    // own list, so the list matches weeklyClosed.
    const closedTickets = weeklyTickets.filter(ticket =>
      statusSets.terminal.has(ticket.status) && !isAutoHelpResolved(ticket),
    );
    const autoHelpResolvedTickets = weeklyTickets.filter(ticket =>
      statusSets.terminal.has(ticket.status) && isAutoHelpResolved(ticket),
    );

    // Currently open tickets (snapshot)
    const openTickets = technician.tickets.filter(ticket =>
      statusSets.openLike.has(ticket.status),
    );

    // Compute avoidance analysis for this technician's week (opt-in)
    let avoidance = null;
    if (wantsAvoidance(req)) {
      try {
        avoidance = await computeTechnicianAvoidanceWeeklyDetail(
          technician, weekStartDate, weekEndDate, timezone, req.workspaceId, { excludeNoise },
        );
      } catch (err) {
        logger.error(`Weekly avoidance analysis failed for technician ${techId}:`, err);
      }
    }

    // Per-tech rejection counts: rolling windows + period-scoped for selected week
    const weekStartUTC = new Date(weekStartDate.toISOString().slice(0, 10) + 'T00:00:00Z');
    const weekEndUTC = new Date(weekEndDate.toISOString().slice(0, 10) + 'T23:59:59Z');
    const { rej7d: w_r7, rej30d: w_r30, rejLifetime: w_rL, rejPeriod: w_rP } =
      await getRejectionCounts(req.workspaceId, weekStartUTC, weekEndUTC);

    res.json({
      success: true,
      data: {
        id: technician.id,
        name: technician.name,
        email: technician.email,
        photoUrl: technician.photoUrl,
        timezone: technician.timezone,
        workStartTime: technician.workStartTime || null,
        workEndTime: technician.workEndTime || null,
        isActive: technician.isActive,
        weekStart: formatDateInTimezone(weekStartDate, timezone),
        weekEnd: formatDateInTimezone(weekEndDate, timezone),

        ...weeklyStats,

        categoryMode: getCategoryMode(req.workspaceId),
        openTickets: openTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        weeklyTickets: weeklyTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        selfPickedTickets: selfPickedTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        assignedTickets: assignedTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        closedTickets: closedTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        autoHelpResolvedTickets: autoHelpResolvedTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        avoidance,
        rejectedThisPeriod: w_rP[techId] || 0,
        rejected7d: w_r7[techId] || 0,
        rejected30d: w_r30[techId] || 0,
        rejectedLifetime: w_rL[techId] || 0,
      },
    });
  }),
);

/**
 * GET /api/dashboard/technician/:id/monthly
 * Get monthly stats for a single technician
 * Query params:
 *   - month: "YYYY-MM" (optional, defaults to current month)
 *   - timezone: Timezone for date calculations (default: America/Vancouver)
 */
router.get(
  '/technician/:id/monthly',
  readCache(15_000),
  asyncHandler(async (req, res) => {
    const techId = parseInt(req.params.id, 10);
    const timezone = req.query.timezone || 'America/Vancouver';
    const monthParam = req.query.month; // Format: "YYYY-MM"

    if (isNaN(techId)) {
      return res.status(400).json({ success: false, message: 'Invalid technician ID' });
    }

    const excludeNoise = req.query.excludeNoise === 'true';

    logger.debug(`Fetching monthly stats for technician ${techId}, month: ${monthParam || 'current'}`);

    // Parse month into first-of-month and last-of-month dates
    let monthStartDate;
    if (monthParam) {
      const [year, month] = monthParam.split('-').map(Number);
      monthStartDate = new Date(year, month - 1, 1, 12, 0, 0);
    } else {
      const now = new Date();
      monthStartDate = new Date(now.getFullYear(), now.getMonth(), 1, 12, 0, 0);
    }
    const monthEndDate = new Date(monthStartDate.getFullYear(), monthStartDate.getMonth() + 1, 0, 12, 0, 0);

    // statusSets: Phase 8b, once per request — before the scoped load.
    const [statusSets, assignerNames] = await Promise.all([
      statusService.baseStatusSets(req.workspaceId),
      settingsRepository.getAssignerNames(req.workspaceId),
    ]);

    // The month's tickets + open backlog + the month's CSAT only (QA 09-25).
    const technician = await technicianRepository.getByIdScoped(techId, {
      start: monthStartDate, end: monthEndDate, openStatuses: statusSets.openLike, excludeNoise,
    });
    if (!technician || technician.workspaceId !== req.workspaceId) {
      return res.status(404).json({ success: false, message: 'Technician not found' });
    }

    // Calculate monthly stats
    const monthlyStats = calculateTechnicianMonthlyStats(
      technician,
      monthStartDate,
      monthEndDate,
      timezone,
      assignerNames,
      statusSets,
    );

    // Get tickets assigned during the month for display
    const monthStartRange = getTodayRange(timezone, monthStartDate);
    const monthEndRange = getTodayRange(timezone, monthEndDate);
    const monthlyTickets = technician.tickets.filter(ticket => {
      const assignDate = ticket.firstAssignedAt
        ? new Date(ticket.firstAssignedAt)
        : new Date(ticket.createdAt);
      return assignDate >= monthStartRange.start && assignDate <= monthEndRange.end;
    });

    const selfPickedTickets = monthlyTickets.filter((ticket) => tookItself(ticket, technician.name, assignerNames));
    const assignedTickets = monthlyTickets.filter((ticket) => !tookItself(ticket, technician.name, assignerNames));
    const closedTickets = monthlyTickets.filter(ticket =>
      statusSets.terminal.has(ticket.status) && !isAutoHelpResolved(ticket),
    );
    const autoHelpResolvedTickets = monthlyTickets.filter(ticket =>
      statusSets.terminal.has(ticket.status) && isAutoHelpResolved(ticket),
    );
    const openTickets = technician.tickets.filter(ticket =>
      statusSets.openLike.has(ticket.status),
    );

    // Compute avoidance analysis for the month (opt-in)
    let avoidance = null;
    if (wantsAvoidance(req)) {
      try {
        avoidance = await computeTechnicianAvoidanceMonthlyDetail(
          technician, monthStartDate, monthEndDate, timezone, req.workspaceId, { excludeNoise },
        );
      } catch (err) {
        logger.error(`Monthly avoidance analysis failed for technician ${techId}:`, err);
      }
    }

    const monthStr = monthStartDate.toLocaleDateString('en-CA').slice(0, 7); // "YYYY-MM"

    // Per-tech rejection counts: rolling windows + period-scoped for selected month
    const monthStartUTC = new Date(monthStartDate.toISOString().slice(0, 10) + 'T00:00:00Z');
    const monthEndUTC = new Date(monthEndDate.toISOString().slice(0, 10) + 'T23:59:59Z');
    const { rej7d: m_r7, rej30d: m_r30, rejLifetime: m_rL, rejPeriod: m_rP } =
      await getRejectionCounts(req.workspaceId, monthStartUTC, monthEndUTC);

    res.json({
      success: true,
      data: {
        id: technician.id,
        name: technician.name,
        email: technician.email,
        photoUrl: technician.photoUrl,
        timezone: technician.timezone,
        workStartTime: technician.workStartTime || null,
        workEndTime: technician.workEndTime || null,
        isActive: technician.isActive,
        monthStart: formatDateInTimezone(monthStartDate, timezone),
        monthEnd: formatDateInTimezone(monthEndDate, timezone),
        month: monthStr,

        ...monthlyStats,

        categoryMode: getCategoryMode(req.workspaceId),
        openTickets: openTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        monthlyTickets: monthlyTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        selfPickedTickets: selfPickedTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        assignedTickets: assignedTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        closedTickets: closedTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        autoHelpResolvedTickets: autoHelpResolvedTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        avoidance,
        rejectedThisPeriod: m_rP[techId] || 0,
        rejected7d: m_r7[techId] || 0,
        rejected30d: m_r30[techId] || 0,
        rejectedLifetime: m_rL[techId] || 0,
      },
    });
  }),
);

/**
 * GET /api/dashboard/technicians
 * Light list of the workspace's active technicians (identity only, no
 * tickets) for pickers such as the Timeline Explorer, which used to pull the
 * whole daily dashboard just to get names (QA 09-25). One photo per person,
 * never per ticket.
 */
router.get(
  '/technicians',
  readCache(60_000),
  asyncHandler(async (req, res) => {
    const techs = await technicianRepository.getAllActive(req.workspaceId, { lite: true });
    res.json({
      success: true,
      data: {
        technicians: techs.map((t) => ({
          id: t.id,
          name: t.name,
          email: t.email,
          // No photoUrl (perf Phase 2C): the web app merges photos from the
          // shared, cached GET /api/tickets/meta/photos map.
          isActive: t.isActive,
          timezone: t.timezone,
          location: t.location,
          workStartTime: t.workStartTime || null,
          workEndTime: t.workEndTime || null,
        })),
      },
    });
  }),
);

/**
 * GET /api/dashboard/timeline
 * Fetch full coverage timeline data for one or more technicians.
 * Used by the Timeline Explorer page for multi-technician views.
 *
 * Query params:
 *   - techIds:    comma-separated technician IDs (required, e.g. "3,5,8")
 *   - date:       daily mode — YYYY-MM-DD (default: today)
 *   - weekStart:  weekly mode — Monday YYYY-MM-DD
 *   - month:      monthly mode — YYYY-MM
 *   - timezone:   IANA timezone (default: America/Vancouver)
 *
 * Response: { technicians: [{ id, name, timezone, workStartTime, workEndTime, avoidance }] }
 */
router.get(
  '/timeline',
  readCache(30_000),
  asyncHandler(async (req, res) => {
    const timezone = req.query.timezone || 'America/Vancouver';
    const excludeNoise = req.query.excludeNoise === 'true';
    const rawIds = req.query.techIds || '';
    const techIds = rawIds.split(',').map(Number).filter((n) => !isNaN(n) && n > 0);

    if (techIds.length === 0) {
      return res.status(400).json({ success: false, message: 'At least one techId is required' });
    }

    // Determine period type and date range
    let periodType = 'daily';
    let rangeStart, rangeEnd;

    if (req.query.month) {
      periodType = 'monthly';
      const [year, month] = req.query.month.split('-').map(Number);
      rangeStart = new Date(year, month - 1, 1, 12, 0, 0);
      rangeEnd   = new Date(year, month, 0, 12, 0, 0); // last day of month
    } else if (req.query.weekStart) {
      periodType = 'weekly';
      const [y, m, d] = req.query.weekStart.split('-').map(Number);
      rangeStart = new Date(y, m - 1, d, 12, 0, 0);
      rangeEnd   = new Date(y, m - 1, d + 6, 12, 0, 0);
    } else {
      periodType = 'daily';
      if (req.query.date) {
        const [y, m, d] = req.query.date.split('-').map(Number);
        rangeStart = new Date(y, m - 1, d, 12, 0, 0);
      } else {
        rangeStart = new Date();
        rangeStart.setHours(12, 0, 0, 0);
      }
      rangeEnd = rangeStart;
    }

    logger.debug(`Timeline endpoint: periodType=${periodType}, techIds=${techIds.join(',')}, range=${rangeStart.toISOString()} – ${rangeEnd.toISOString()}`);

    // Fetch avoidance data for all techs in parallel
    const techResults = await Promise.all(
      techIds.map(async (techId) => {
        // Identity only — the avoidance analysis reads tech.id and loads the
        // period's workspace tickets itself; the lifetime ticket include that
        // getById carried was never read here (QA 09-25).
        const tech = await technicianRepository.getIdentityById(techId);
        if (!tech) {
          logger.warn(`Timeline: technician ${techId} not found`);
          return null;
        }

        if (tech.workspaceId !== req.workspaceId) {
          logger.warn(`Timeline: technician ${techId} not in workspace ${req.workspaceId}`);
          return null;
        }

        let avoidance = null;
        try {
          if (periodType === 'monthly') {
            avoidance = await computeTechnicianAvoidanceMonthlyDetail(tech, rangeStart, rangeEnd, timezone, req.workspaceId, { excludeNoise });
          } else if (periodType === 'weekly') {
            avoidance = await computeTechnicianAvoidanceWeeklyDetail(tech, rangeStart, rangeEnd, timezone, req.workspaceId, { excludeNoise });
          } else {
            avoidance = await computeTechnicianAvoidanceDetail(tech, rangeStart, rangeEnd, req.workspaceId, { excludeNoise });
          }
        } catch (err) {
          logger.error(`Timeline avoidance failed for tech ${techId}:`, err);
        }

        return {
          id: tech.id,
          name: tech.name,
          email: tech.email,
          // No photoUrl (perf Phase 2C): photos come from /tickets/meta/photos.
          timezone: tech.timezone,
          workStartTime: tech.workStartTime || null,
          workEndTime: tech.workEndTime || null,
          isActive: tech.isActive,
          avoidance,
        };
      }),
    );

    const technicians = techResults.filter(Boolean);
    await enrichTimelineTicketsWithHistory(technicians, req.workspaceId);

    res.json({
      success: true,
      data: {
        technicians,
        periodType,
        periodStart: formatDateInTimezone(rangeStart, timezone),
        periodEnd: formatDateInTimezone(rangeEnd, timezone),
      },
    });
  }),
);

/**
 * GET /api/dashboard/monthly
 * Get monthly aggregated dashboard data with daily breakdown
 * Query params:
 *   - monthStart: First day of the month (YYYY-MM-DD, optional - defaults to current month)
 *   - timezone: Timezone for date calculations (default: America/Vancouver)
 */
router.get(
  '/monthly',
  readCache(15_000),
  asyncHandler(async (req, res) => {
    const timezone = req.query.timezone || 'America/Vancouver';
    const monthStartParam = req.query.monthStart; // Format: YYYY-MM-DD

    const excludeNoise = req.query.excludeNoise === 'true';

    logger.debug(`Fetching monthly dashboard for timezone: ${timezone}, monthStart: ${monthStartParam || 'current month'}, excludeNoise: ${excludeNoise}`);

    // Calculate month start and end
    let monthStartDate;
    if (monthStartParam) {
      // Use provided month start (first day of the month)
      const [year, month, day] = monthStartParam.split('-').map(Number);
      monthStartDate = new Date(year, month - 1, day, 12, 0, 0);
    } else {
      // Calculate current month's first day
      const now = new Date();
      monthStartDate = new Date(now.getFullYear(), now.getMonth(), 1, 12, 0, 0);
    }

    // Calculate month end (last day of the month)
    const monthEndDate = new Date(monthStartDate.getFullYear(), monthStartDate.getMonth() + 1, 0, 12, 0, 0);

    logger.debug(`Month range: ${monthStartDate.toISOString()} to ${monthEndDate.toISOString()}`);

    // Get timezone-aware UTC boundaries for the scoped query
    const monthStartRange = getTodayRange(timezone, monthStartDate);
    const monthEndRange = getTodayRange(timezone, monthEndDate);

    // Fetch active technicians, service account names and status registry in
    // parallel (statusSets resolved once per request — Phase 8b).
    const [technicians, assignerNames, statusSets] = await Promise.all([
      technicianRepository.getAllActiveScoped(monthStartRange.start, monthEndRange.end, { excludeNoise, workspaceId: req.workspaceId }),
      settingsRepository.getAssignerNames(req.workspaceId),
      statusService.baseStatusSets(req.workspaceId),
    ]);

    // Use statsCalculator for consistent calculations
    const monthlyData = calculateMonthlyDashboard(
      technicians,
      monthStartDate,
      monthEndDate,
      timezone,
      assignerNames,
      statusSets,
    );

    // Fetch leave info for the month
    const monthStartStr = formatDateInTimezone(monthStartDate, timezone);
    const monthEndStr = formatDateInTimezone(monthEndDate, timezone);
    let leaveInfoMap = {};
    try {
      leaveInfoMap = await vtService.getLeaveInfoForDashboard(req.workspaceId, monthStartStr, monthEndStr);
    } catch (err) {
      logger.debug('VT leave info not available for monthly:', err.message);
    }

    // Fetch per-tech rejection counts: rolling windows + selected-month count
    const { rej7d: m_rej7d, rej30d: m_rej30d, rejLifetime: m_rejLifetime, rejPeriod: m_rejPeriod } =
      await getRejectionCounts(req.workspaceId, monthStartRange.start, monthEndRange.end);

    // Also return technicians with their tickets filtered by month for frontend filtering
    const techniciansWithMonthTickets = technicians.map(tech => {
      const monthTickets = tech.tickets.filter(ticket => {
        const assignDate = ticket.firstAssignedAt
          ? new Date(ticket.firstAssignedAt)
          : new Date(ticket.createdAt);
        return assignDate >= monthStartDate && assignDate <= monthEndDate;
      });

      // Calculate CSAT stats for this technician for the month
      const csatTickets = tech.tickets.filter(ticket =>
        ticket.csatScore !== null &&
        ticket.csatSubmittedAt &&
        new Date(ticket.csatSubmittedAt) >= monthStartDate &&
        new Date(ticket.csatSubmittedAt) <= monthEndDate,
      );

      const csatCount = csatTickets.length;
      const csatAverage = csatCount > 0
        ? csatTickets.reduce((sum, t) => sum + (t.csatScore || 0), 0) / csatCount
        : null;

      return {
        id: tech.id,
        name: tech.name,
        email: tech.email,
        // No photoUrl (perf Phase 2C): photos come from /tickets/meta/photos.
        timezone: tech.timezone,
        categoryMode: getCategoryMode(req.workspaceId),
        tickets: monthTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        monthlyCSATCount: csatCount,
        monthlyCSATAverage: csatAverage,
        leaveInfo: leaveInfoMap[tech.id] || {},
        rejectedThisPeriod: m_rejPeriod[tech.id] || 0,
        rejected7d: m_rej7d[tech.id] || 0,
        rejected30d: m_rej30d[tech.id] || 0,
        rejectedLifetime: m_rejLifetime[tech.id] || 0,
      };
    });

    res.json({
      success: true,
      data: {
        ...monthlyData,
        technicians: techniciansWithMonthTickets,
        serviceAccountNames: assignerNames.serviceAccountNames,
        automationAssignerNames: assignerNames.automationNames,
        timestamp: new Date().toISOString(),
      },
    });
  }),
);

/**
 * GET /api/dashboard/technician/:id/csat
 * Get all CSAT responses for a specific technician
 */
router.get(
  '/technician/:id/csat',
  readCache(15_000),
  asyncHandler(async (req, res) => {
    const techId = parseInt(req.params.id, 10);

    if (isNaN(techId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid technician ID',
      });
    }

    // Lightweight ownership check (same reason as activity-calendar below).
    const technician = await prisma.technician.findUnique({
      where: { id: techId },
      select: { id: true, name: true, email: true, workspaceId: true },
    });
    if (!technician || technician.workspaceId !== req.workspaceId) {
      return res.status(404).json({ success: false, message: 'Technician not found' });
    }

    // Get all tickets with CSAT for this technician
    const csatTickets = await ticketRepository.getTicketsWithCSATByTechnician(techId, req.workspaceId);

    logger.debug(`Found ${csatTickets.length} CSAT responses for technician ${techId}`);

    res.json({
      success: true,
      data: {
        id: technician.id,
        name: technician.name,
        email: technician.email,
        categoryMode: getCategoryMode(req.workspaceId),
        csatTickets: csatTickets.map((ticket) => transformTicket(ticket, req.workspaceId)),
        totalCSAT: csatTickets.length,
        averageScore: csatTickets.length > 0
          ? (csatTickets.reduce((sum, t) => sum + (t.csatScore || 0), 0) / csatTickets.length).toFixed(2)
          : null,
      },
    });
  }),
);

/**
 * GET /api/dashboard/technician/:id/feedback
 * First-party satisfaction feedback (1-5 + comments) for a technician.
 */
router.get(
  '/technician/:id/feedback',
  readCache(15_000),
  asyncHandler(async (req, res) => {
    const techId = parseInt(req.params.id, 10);
    if (isNaN(techId)) {
      return res.status(400).json({ success: false, message: 'Invalid technician ID' });
    }
    const technician = await prisma.technician.findUnique({
      where: { id: techId },
      select: { id: true, name: true, email: true, workspaceId: true },
    });
    if (!technician || technician.workspaceId !== req.workspaceId) {
      return res.status(404).json({ success: false, message: 'Technician not found' });
    }

    const records = await ticketRepository.getTicketsWithFeedbackByTechnician(techId, req.workspaceId);
    const total = records.length;
    const satisfied = records.filter((t) => (t.feedback?.score || 0) >= 4).length;

    res.json({
      success: true,
      data: {
        id: technician.id,
        name: technician.name,
        email: technician.email,
        categoryMode: getCategoryMode(req.workspaceId),
        feedbackTickets: records.map((ticket) => ({ ...transformTicket(ticket, req.workspaceId), feedback: ticket.feedback })),
        totalFeedback: total,
        averageScore: total ? Number((records.reduce((s, t) => s + (t.feedback?.score || 0), 0) / total).toFixed(2)) : null,
        averageNormalized: total ? Math.round(records.reduce((s, t) => s + (t.feedback?.normalizedScore || 0), 0) / total) : null,
        topTwoBoxCount: satisfied,
        topTwoBoxPct: total ? Number(((satisfied / total) * 100).toFixed(1)) : null,
      },
    });
  }),
);

/**
 * GET /api/dashboard/technician/:id/activity-calendar
 * Per-day handled-ticket counts (assignment-date convention, PT boundaries)
 * feeding the agent page's activity heatmap.
 * Query params:
 *   - days: trailing window size (default 365, max 400)
 *   - timezone: IANA TZ for day bucketing (default America/Vancouver)
 * Response: { days: [{ date: 'YYYY-MM-DD', count }] } (only non-zero days).
 */
router.get(
  '/technician/:id/activity-calendar',
  readCache(60_000),
  asyncHandler(async (req, res) => {
    const techId = parseInt(req.params.id, 10);
    if (isNaN(techId)) {
      return res.status(400).json({ success: false, message: 'Invalid technician ID' });
    }
    const daysRaw = parseInt(req.query.days, 10);
    const days = Number.isFinite(daysRaw) ? Math.min(Math.max(daysRaw, 1), 400) : 365;
    const timezone = req.query.timezone || 'America/Vancouver';

    // Lightweight ownership check — the full getById include (every ticket)
    // would defeat the point of this endpoint's skinny query.
    const technician = await prisma.technician.findUnique({
      where: { id: techId },
      select: { id: true, workspaceId: true },
    });
    if (!technician || technician.workspaceId !== req.workspaceId) {
      return res.status(404).json({ success: false, message: 'Technician not found' });
    }

    const dayCounts = await getActivityCalendar({
      technicianId: techId,
      workspaceId: req.workspaceId,
      days,
      timezone,
    });

    res.json({ success: true, data: { days: dayCounts } });
  }),
);

/**
 * GET /api/dashboard/technician/:id/bounced
 * Return tickets this technician picked up and then rejected back to the queue.
 * Query params:
 *   - start=YYYY-MM-DD & end=YYYY-MM-DD: custom date range (inclusive).
 *     When both provided, overrides window. Used for deep-linking from
 *     the dashboard Rej badge (e.g. "only show rejections on Apr 17").
 *   - window: '7d' | '30d' | 'all' (default '7d')
 *   - timezone: IANA TZ for interpreting start/end (default America/Vancouver)
 */
router.get(
  '/technician/:id/bounced',
  // Short TTL: the agent page, its prefetch and a re-mount ask for the same
  // range within seconds (QA 09-25). Rejections are rare, 15 s staleness is fine.
  readCache(15_000),
  asyncHandler(async (req, res) => {
    const techId = parseInt(req.params.id, 10);
    const { start, end } = req.query;
    const timezone = req.query.timezone || 'America/Vancouver';
    const window = req.query.window === '30d' || req.query.window === 'all' ? req.query.window : '7d';

    const where = {
      technicianId: techId,
      workspaceId: req.workspaceId,
      endMethod: 'rejected',
    };

    // Custom date range takes precedence over window presets
    if (start && end && /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end)) {
      const [sy, sm, sd] = start.split('-').map(Number);
      const [ey, em, ed] = end.split('-').map(Number);
      const startDate = new Date(sy, sm - 1, sd, 12, 0, 0);
      const endDate = new Date(ey, em - 1, ed, 12, 0, 0);
      const { start: rangeStart } = getTodayRange(timezone, startDate);
      const { end: rangeEnd } = getTodayRange(timezone, endDate);
      where.endedAt = { gte: rangeStart, lte: rangeEnd };
    } else if (window !== 'all') {
      const daysAgo = window === '30d' ? 30 : 7;
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - daysAgo);
      where.endedAt = { gte: cutoff };
    }

    const rejections = await prisma.ticketAssignmentEpisode.findMany({
      where,
      orderBy: { endedAt: 'desc' },
      include: {
        ticket: {
          select: {
            id: true,
            freshserviceTicketId: true,
            subject: true,
            status: true,
            priority: true,
            ticketCategory: true,
            tpSkill: true,
            tpSubskill: true,
            internalCategoryId: true,
            internalCategory: { select: { id: true, name: true } },
            internalSubcategoryId: true,
            internalSubcategory: { select: { id: true, name: true, parentId: true } },
            taxonomyReviewNeeded: true,
            assignedTechId: true,
            // No photoUrl per row (each can be ~11 KB) — the current holders'
            // photos travel once in `holderPhotos` below.
            assignedTech: { select: { id: true, name: true } },
            requester: { select: { name: true, email: true } },
          },
        },
      },
    });

    const holderIds = [...new Set(rejections.map((r) => r.ticket?.assignedTechId).filter(Boolean))];
    const holders = holderIds.length
      ? await prisma.technician.findMany({
        where: { id: { in: holderIds } },
        select: { id: true, photoUrl: true },
      })
      : [];
    const holderPhotos = Object.fromEntries(
      holders.filter((h) => h.photoUrl).map((h) => [h.id, h.photoUrl]),
    );

    const rows = rejections.map((r) => ({
      episodeId: r.id,
      startedAt: r.startedAt,
      endedAt: r.endedAt,
      startMethod: r.startMethod,
      endActorName: r.endActorName,
      ticket: r.ticket ? {
        ...transformTicket(r.ticket, req.workspaceId),
        freshserviceTicketId: r.ticket.freshserviceTicketId?.toString(),
      } : null,
    }));

    res.json({
      success: true,
      data: {
        window,
        rangeStart: start || null,
        rangeEnd: end || null,
        rejections: rows,
        holderPhotos,
      },
    });
  }),
);

/**
 * GET /api/dashboard/ticket/:id/history
 * Return the full ownership timeline for a ticket (all episodes + FS-sourced events).
 * Used by the run-detail handoff strip and the ticket detail drawer.
 */
router.get(
  '/ticket/:id/history',
  asyncHandler(async (req, res) => {
    // Accept either our internal id or a FreshService ticket id
    const idParam = req.params.id;
    const ticket = await prisma.ticket.findFirst({
      where: {
        workspaceId: req.workspaceId,
        OR: [
          { id: /^\d+$/.test(idParam) ? parseInt(idParam, 10) : -1 },
          { freshserviceTicketId: /^\d+$/.test(idParam) ? BigInt(idParam) : BigInt(0) },
        ],
      },
      select: { id: true, freshserviceTicketId: true, subject: true, assignedTechId: true },
    });
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found' });

    const [episodes, activities] = await Promise.all([
      prisma.ticketAssignmentEpisode.findMany({
        where: { ticketId: ticket.id },
        orderBy: { startedAt: 'asc' },
        include: { technician: { select: { id: true, name: true } } },
      }),
      prisma.ticketActivity.findMany({
        where: {
          ticketId: ticket.id,
          activityType: { in: ['self_picked', 'coordinator_assigned', 'rejected', 'reassigned', 'group_changed'] },
        },
        orderBy: { performedAt: 'asc' },
      }),
    ]);

    res.json({
      success: true,
      data: {
        ticket: { ...ticket, freshserviceTicketId: ticket.freshserviceTicketId?.toString() },
        episodes: episodes.map((e) => ({
          id: e.id,
          techId: e.technicianId,
          techName: e.technician?.name || null,
          startedAt: e.startedAt,
          endedAt: e.endedAt,
          startMethod: e.startMethod,
          startAssignedByName: e.startAssignedByName,
          endMethod: e.endMethod,
          endActorName: e.endActorName,
        })),
        events: activities.map((a) => ({
          id: a.id,
          type: a.activityType,
          at: a.performedAt,
          by: a.performedBy,
          details: a.details,
        })),
      },
    });
  }),
);

export default router;
