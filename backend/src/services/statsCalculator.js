/**
 * Centralized Statistics Calculator Service
 *
 * This service provides a single source of truth for all ticket statistics calculations
 * across daily, weekly, and technician-specific views. This ensures consistency and
 * prevents discrepancies between different endpoints.
 */

import { getTodayRange, formatDateInTimezone } from '../utils/timezone.js';
import { getLoadLevel } from '../config/constants.js';
import { AUTO_HELP_RESOLVED_KIND, isAutoHelpResolved } from '../utils/autoHelpMetrics.js';
import { assignerKind, assignerNamesOf } from '../utils/assignerKind.js';

/**
 * Per-workspace status registry support (Phase 8b, QA 08-04 #12).
 *
 * These calculators are HOT, synchronous, per-ticket loops — they must never
 * await a registry lookup per row. Callers that know the workspace resolve
 * `statusService.baseStatusSets(workspaceId)` ONCE per request and pass the
 * resulting `{ open, pending, openLike, terminal }` name Sets in as the
 * trailing `statusSets` argument; omitted (older callers, tests), the
 * canonical 4 apply — byte-for-byte the old hardcoded behavior.
 */
const CANONICAL_STATUS_SETS = {
  open: new Set(['Open']),
  pending: new Set(['Pending']),
  openLike: new Set(['Open', 'Pending']),
  terminal: new Set(['Resolved', 'Closed']),
};
const setsOf = (statusSets) => statusSets || CANONICAL_STATUS_SETS;
// Parked tickets (plans/PARKED_BUILD_PLAN.md) wait on purpose: not open
// work, not load. They are counted separately as parkedTicketCount.
const isOpenWork = (sets, ticket) => sets.openLike.has(ticket.status) && !ticket.parkedUntil;
const parkedCountOf = (sets, tickets) => (tickets || []).filter((t) => t.parkedUntil && sets.openLike.has(t.status)).length;
// Auto-help (P1): a ticket Auto-help resolved (tickets.resolved_by_kind
// 'auto_help') is not the agent's close — it is counted on its own line.
// The rule lives in utils/autoHelpMetrics.js (one rule for every surface).
export { AUTO_HELP_RESOLVED_KIND };
const isAgentClose = (sets, ticket) => sets.terminal.has(ticket.status) && !isAutoHelpResolved(ticket);
const isAutoHelpClose = (sets, ticket) => sets.terminal.has(ticket.status) && isAutoHelpResolved(ticket);

/**
 * Calculate statistics for a single technician for a given date range
 * @param {Object} technician - Technician object with tickets array
 * @param {Date} rangeStart - Start of date range
 * @param {Date} rangeEnd - End of date range
 * @param {boolean} isViewingToday - Whether we're viewing current day
 * @param {Object|null} statusSets - Optional per-workspace status name Sets (see above)
 * @returns {Object} Calculated statistics for the technician
 */
export function calculateTechnicianDailyStats(technician, rangeStart, rangeEnd, isViewingToday = true, serviceAccountNames = [], statusSets = null) {
  const tech = technician;
  const sets = setsOf(statusSets);

  // Calculate open tickets based on viewing mode
  let openTickets;

  if (isViewingToday) {
    // All currently open tickets
    openTickets = tech.tickets.filter(ticket =>
      isOpenWork(sets, ticket),
    );
  } else {
    // Historical approximation: tickets assigned before/on date that are still open
    // PLUS tickets assigned on date that are now closed
    const ticketsAssignedBeforeOrOnDate = tech.tickets.filter(ticket => {
      const assignDate = ticket.firstAssignedAt
        ? new Date(ticket.firstAssignedAt)
        : new Date(ticket.createdAt);
      return assignDate <= rangeEnd;
    });

    const stillOpen = ticketsAssignedBeforeOrOnDate.filter(ticket =>
      isOpenWork(sets, ticket),
    );

    const assignedOnDateNowClosed = tech.tickets.filter(ticket => {
      const assignDate = ticket.firstAssignedAt
        ? new Date(ticket.firstAssignedAt)
        : new Date(ticket.createdAt);
      const isAssignedOnDate = assignDate >= rangeStart && assignDate <= rangeEnd;
      const isClosed = sets.terminal.has(ticket.status);
      return isAssignedOnDate && isClosed;
    });

    openTickets = [...stillOpen, ...assignedOnDateNowClosed];
  }

  // Tickets assigned on the selected date
  // Use firstAssignedAt if available, otherwise fall back to createdAt
  const ticketsToday = tech.tickets.filter(ticket => {
    const assignDate = ticket.firstAssignedAt
      ? new Date(ticket.firstAssignedAt)
      : new Date(ticket.createdAt);
    return assignDate >= rangeStart && assignDate <= rangeEnd;
  });

  // Who assigned each ticket (utils/assignerKind.js). App = the AI plus
  // rules and integrations (not a person); Assigned = a person.
  const names = assignerNamesOf(serviceAccountNames);
  const kindOf = (ticket) => assignerKind(ticket, tech.name, names);
  const selfPickedToday = ticketsToday.filter((t) => kindOf(t) === 'self').length;
  const loggedToday = ticketsToday.filter((t) => kindOf(t) === 'logged').length;
  const aiAssignedToday = ticketsToday.filter((t) => kindOf(t) === 'ai').length;
  const automationAssignedToday = ticketsToday.filter((t) => kindOf(t) === 'automation').length;
  const appAssignedToday = aiAssignedToday + automationAssignedToday;
  const assignedTicketsToday = ticketsToday.filter((t) => kindOf(t) === 'person');
  const assignedToday = assignedTicketsToday.length;

  // Get list of coordinators who assigned tickets (with counts), excluding service accounts
  const assignerCounts = {};
  assignedTicketsToday.forEach(ticket => {
    if (ticket.assignedBy && ticket.assignedBy !== tech.name) {
      assignerCounts[ticket.assignedBy] = (assignerCounts[ticket.assignedBy] || 0) + 1;
    }
  });

  const assigners = Object.entries(assignerCounts)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  // Closed tickets assigned on the selected date
  const closedToday = tech.tickets.filter(ticket => {
    const assignDate = ticket.firstAssignedAt
      ? new Date(ticket.firstAssignedAt)
      : new Date(ticket.createdAt);
    return isAgentClose(sets, ticket) &&
           assignDate >= rangeStart &&
           assignDate <= rangeEnd;
  }).length;
  // Resolved by Auto-help (not in closedToday), same assignment-date rule.
  const autoHelpResolvedToday = tech.tickets.filter(ticket => {
    const assignDate = ticket.firstAssignedAt
      ? new Date(ticket.firstAssignedAt)
      : new Date(ticket.createdAt);
    return isAutoHelpClose(sets, ticket) &&
           assignDate >= rangeStart &&
           assignDate <= rangeEnd;
  }).length;

  // Breakdown of open tickets by BASE status (custom Open-base names count
  // as open, Pending-base ones as pending)
  const openOnlyCount = openTickets.filter(t => sets.open.has(t.status)).length;
  const pendingCount = openTickets.filter(t => sets.pending.has(t.status)).length;

  // Load level based on current open tickets
  const loadLevel = isViewingToday ? getLoadLevel(openTickets.length) : 'light';

  // CSAT statistics for the date range
  const csatTickets = tech.tickets.filter(ticket =>
    ticket.csatScore !== null &&
    ticket.csatSubmittedAt &&
    new Date(ticket.csatSubmittedAt) >= rangeStart &&
    new Date(ticket.csatSubmittedAt) <= rangeEnd,
  );

  const csatCount = csatTickets.length;
  const csatAverage = csatCount > 0
    ? csatTickets.reduce((sum, t) => sum + (t.csatScore || 0), 0) / csatCount
    : null;

  return {
    openTicketCount: openTickets.length,
    parkedTicketCount: parkedCountOf(sets, tech.tickets),
    openOnlyCount,
    pendingCount,
    totalTicketsToday: ticketsToday.length,
    selfPickedToday,
    loggedToday,
    appAssignedToday,
    aiAssignedToday,
    automationAssignedToday,
    assignedToday,
    assigners,
    closedToday,
    autoHelpResolvedToday,
    loadLevel,
    openTickets,
    ticketsToday, // Tickets assigned on the selected date (for daily view filtering)
    csatCount,
    csatAverage,
  };
}

/**
 * Calculate weekly aggregated statistics for a single technician
 * @param {Object} technician - Technician object with tickets array
 * @param {Date} weekStart - Monday of the week
 * @param {Date} weekEnd - Sunday of the week
 * @param {string} timezone - Timezone for date calculations
 * @returns {Object} Weekly statistics for the technician
 */
export function calculateTechnicianWeeklyStats(technician, weekStart, weekEnd, timezone, serviceAccountNames = [], statusSets = null) {
  const tech = technician;
  const sets = setsOf(statusSets);

  // Current open tickets (snapshot, not time-bound)
  const openTickets = tech.tickets.filter(ticket =>
    isOpenWork(sets, ticket),
  );

  const openOnlyCount = openTickets.filter(t => sets.open.has(t.status)).length;
  const pendingCount = openTickets.filter(t => sets.pending.has(t.status)).length;

  // Build timezone-aware week boundaries (Monday 00:00:00 to Sunday 23:59:59.999)
  const weekStartRange = getTodayRange(timezone, weekStart);
  const weekEndRange = getTodayRange(timezone, weekEnd);
  const tzWeekStart = weekStartRange.start; // Monday 00:00:00 in target timezone
  const tzWeekEnd = weekEndRange.end;       // Sunday 23:59:59.999 in target timezone

  // Tickets assigned during the week (timezone-aware, consistent with dailyBreakdown)
  const weeklyTickets = tech.tickets.filter(ticket => {
    const assignDate = ticket.firstAssignedAt
      ? new Date(ticket.firstAssignedAt)
      : new Date(ticket.createdAt);
    return assignDate >= tzWeekStart && assignDate <= tzWeekEnd;
  });

  // Who assigned each ticket (utils/assignerKind.js), as in the daily stats.
  const names = assignerNamesOf(serviceAccountNames);
  const kindOf = (ticket) => assignerKind(ticket, tech.name, names);
  const weeklySelfPicked = weeklyTickets.filter((t) => kindOf(t) === 'self').length;
  const weeklyLogged = weeklyTickets.filter((t) => kindOf(t) === 'logged').length;
  const weeklyAiAssigned = weeklyTickets.filter((t) => kindOf(t) === 'ai').length;
  const weeklyAutomationAssigned = weeklyTickets.filter((t) => kindOf(t) === 'automation').length;
  const weeklyAppAssigned = weeklyAiAssigned + weeklyAutomationAssigned;
  const assignedTicketsThisWeek = weeklyTickets.filter((t) => kindOf(t) === 'person');
  const weeklyAssigned = assignedTicketsThisWeek.length;

  // Get list of coordinators who assigned tickets this week (with counts), excluding service accounts
  const assignerCounts = {};
  assignedTicketsThisWeek.forEach(ticket => {
    if (ticket.assignedBy && ticket.assignedBy !== tech.name) {
      assignerCounts[ticket.assignedBy] = (assignerCounts[ticket.assignedBy] || 0) + 1;
    }
  });

  const assigners = Object.entries(assignerCounts)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  // Closed tickets assigned during the week (filter weeklyTickets by status)
  // Note: We filter by assignment date (consistent with daily view), not close date
  // because closedAt/resolvedAt fields may be null
  const weeklyClosed = weeklyTickets.filter(ticket =>
    isAgentClose(sets, ticket),
  ).length;
  // Resolved by Auto-help: not the agent's close (team line only).
  const weeklyAutoHelpResolved = weeklyTickets.filter(ticket => isAutoHelpClose(sets, ticket)).length;

  // Weekly totals
  const weeklyTotalCreated = weeklyTickets.length;
  const weeklyNewTickets = weeklyTotalCreated;
  // Auto-help closes leave both sides (a closed ticket is not backlog).
  const weeklyNetChange = weeklyNewTickets - weeklyAutoHelpResolved - weeklyClosed;

  // Daily averages (over 7 days)
  const avgTicketsPerDay = parseFloat((weeklyTotalCreated / 7).toFixed(1));
  const avgSelfPickedPerDay = parseFloat((weeklySelfPicked / 7).toFixed(1));
  const avgClosedPerDay = parseFloat((weeklyClosed / 7).toFixed(1));

  // Daily breakdown
  const dailyBreakdown = [];
  for (let i = 0; i < 7; i++) {
    const date = new Date(weekStart);
    date.setDate(weekStart.getDate() + i);
    date.setHours(12, 0, 0, 0);

    const result = getTodayRange(timezone, date);
    const dayStart = result.start;
    const dayEnd = result.end;

    const dayTickets = tech.tickets.filter(ticket => {
      const assignDate = ticket.firstAssignedAt
        ? new Date(ticket.firstAssignedAt)
        : new Date(ticket.createdAt);
      return assignDate >= dayStart && assignDate <= dayEnd;
    });

    const daySelf = dayTickets.filter((t) => kindOf(t) === 'self').length;
    const dayLogged = dayTickets.filter((t) => kindOf(t) === 'logged').length;
    const dayAppAssigned = dayTickets.filter((t) => kindOf(t) === 'ai' || kindOf(t) === 'automation').length;
    const dayAssigned = dayTickets.filter((t) => kindOf(t) === 'person').length;

    const dayClosed = dayTickets.filter(ticket =>
      isAgentClose(sets, ticket),
    ).length;

    // CSAT for this day
    const dayCSAT = tech.tickets.filter(ticket =>
      ticket.csatScore !== null &&
      ticket.csatSubmittedAt &&
      new Date(ticket.csatSubmittedAt) >= dayStart &&
      new Date(ticket.csatSubmittedAt) <= dayEnd,
    ).length;

    dailyBreakdown.push({
      date: formatDateInTimezone(date, timezone),
      total: dayTickets.length,
      self: daySelf,
      logged: dayLogged,
      appAssigned: dayAppAssigned,
      assigned: dayAssigned,
      closed: dayClosed,
      csatCount: dayCSAT,
    });
  }

  // CSAT statistics for the week
  const weeklyCSATTickets = tech.tickets.filter(ticket =>
    ticket.csatScore !== null &&
    ticket.csatSubmittedAt &&
    new Date(ticket.csatSubmittedAt) >= weekStart &&
    new Date(ticket.csatSubmittedAt) <= weekEnd,
  );

  const weeklyCSATCount = weeklyCSATTickets.length;
  const weeklyCSATAverage = weeklyCSATCount > 0
    ? weeklyCSATTickets.reduce((sum, t) => sum + (t.csatScore || 0), 0) / weeklyCSATCount
    : null;

  return {
    // Current snapshot
    openTicketCount: openTickets.length,
    parkedTicketCount: parkedCountOf(sets, tech.tickets),
    openOnlyCount,
    pendingCount,

    // Weekly totals
    weeklyTotalCreated,
    weeklySelfPicked,
    weeklyLogged,
    weeklyAppAssigned,
    weeklyAiAssigned,
    weeklyAutomationAssigned,
    weeklyAssigned,
    weeklyClosed,
    weeklyAutoHelpResolved,
    assigners, // Array of { name, count } for coordinators who assigned tickets

    // Weekly trends
    weeklyNewTickets,
    weeklyNetChange,

    // Daily averages
    avgTicketsPerDay,
    avgSelfPickedPerDay,
    avgClosedPerDay,

    // Breakdown
    dailyBreakdown,

    // Weekly tickets array (for filtering/search on frontend)
    weeklyTickets,

    loadLevel: getLoadLevel(openTickets.length),

    // CSAT statistics
    weeklyCSATCount,
    weeklyCSATAverage,
  };
}

/**
 * Calculate statistics for a single technician for a given month
 * @param {Object} technician - Technician object with tickets array
 * @param {Date} monthStart - First day of the month (at 12:00:00 local)
 * @param {Date} monthEnd - Last day of the month (at 12:00:00 local)
 * @param {string} timezone - Timezone for date calculations
 * @returns {Object} Monthly statistics for the technician
 */
export function calculateTechnicianMonthlyStats(technician, monthStart, monthEnd, timezone, serviceAccountNames = [], statusSets = null) {
  const tech = technician;
  const sets = setsOf(statusSets);

  // Current open tickets (snapshot, not time-bound)
  const openTickets = tech.tickets.filter(ticket =>
    isOpenWork(sets, ticket),
  );

  const openOnlyCount = openTickets.filter(t => sets.open.has(t.status)).length;
  const pendingCount = openTickets.filter(t => sets.pending.has(t.status)).length;

  // Build timezone-aware month boundaries
  const monthStartRange = getTodayRange(timezone, monthStart);
  const monthEndRange = getTodayRange(timezone, monthEnd);
  const tzMonthStart = monthStartRange.start;
  const tzMonthEnd = monthEndRange.end;

  // Tickets assigned during the month (timezone-aware)
  const monthlyTickets = tech.tickets.filter(ticket => {
    const assignDate = ticket.firstAssignedAt
      ? new Date(ticket.firstAssignedAt)
      : new Date(ticket.createdAt);
    return assignDate >= tzMonthStart && assignDate <= tzMonthEnd;
  });

  const names = assignerNamesOf(serviceAccountNames);
  const kindOf = (ticket) => assignerKind(ticket, tech.name, names);
  const monthlySelfPicked = monthlyTickets.filter((t) => kindOf(t) === 'self').length;
  const monthlyLogged = monthlyTickets.filter((t) => kindOf(t) === 'logged').length;
  const monthlyAiAssigned = monthlyTickets.filter((t) => kindOf(t) === 'ai').length;
  const monthlyAutomationAssigned = monthlyTickets.filter((t) => kindOf(t) === 'automation').length;
  const monthlyAppAssigned = monthlyAiAssigned + monthlyAutomationAssigned;
  const assignedTicketsThisMonth = monthlyTickets.filter((t) => kindOf(t) === 'person');
  const monthlyAssigned = assignedTicketsThisMonth.length;

  const assignerCounts = {};
  assignedTicketsThisMonth.forEach(ticket => {
    if (ticket.assignedBy && ticket.assignedBy !== tech.name) {
      assignerCounts[ticket.assignedBy] = (assignerCounts[ticket.assignedBy] || 0) + 1;
    }
  });

  const assigners = Object.entries(assignerCounts)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  const monthlyClosed = monthlyTickets.filter(ticket =>
    isAgentClose(sets, ticket),
  ).length;

  // Resolved by Auto-help: not the agent's close (team line only).
  const monthlyAutoHelpResolved = monthlyTickets.filter(ticket => isAutoHelpClose(sets, ticket)).length;

  const monthlyTotalCreated = monthlyTickets.length;
  // Auto-help closes leave both sides (a closed ticket is not backlog).
  const monthlyNetChange = monthlyTotalCreated - monthlyAutoHelpResolved - monthlyClosed;

  // Number of days in the month
  const daysInMonth = Math.round((monthEnd.getTime() - monthStart.getTime()) / (1000 * 60 * 60 * 24)) + 1;

  // Daily averages (over all days in month)
  const avgTicketsPerDay = parseFloat((monthlyTotalCreated / daysInMonth).toFixed(1));
  const avgSelfPickedPerDay = parseFloat((monthlySelfPicked / daysInMonth).toFixed(1));
  const avgClosedPerDay = parseFloat((monthlyClosed / daysInMonth).toFixed(1));

  // Daily breakdown (one entry per day)
  const dailyBreakdown = [];
  for (let i = 0; i < daysInMonth; i++) {
    const date = new Date(monthStart);
    date.setDate(monthStart.getDate() + i);
    date.setHours(12, 0, 0, 0);

    const result = getTodayRange(timezone, date);
    const dayStart = result.start;
    const dayEnd = result.end;

    const dayTickets = tech.tickets.filter(ticket => {
      const assignDate = ticket.firstAssignedAt
        ? new Date(ticket.firstAssignedAt)
        : new Date(ticket.createdAt);
      return assignDate >= dayStart && assignDate <= dayEnd;
    });

    const daySelf = dayTickets.filter((t) => kindOf(t) === 'self').length;
    const dayLogged = dayTickets.filter((t) => kindOf(t) === 'logged').length;
    const dayAppAssigned = dayTickets.filter((t) => kindOf(t) === 'ai' || kindOf(t) === 'automation').length;
    const dayAssigned = dayTickets.filter((t) => kindOf(t) === 'person').length;

    const dayClosed = dayTickets.filter(ticket =>
      isAgentClose(sets, ticket),
    ).length;

    dailyBreakdown.push({
      date: formatDateInTimezone(date, timezone),
      total: dayTickets.length,
      self: daySelf,
      logged: dayLogged,
      appAssigned: dayAppAssigned,
      assigned: dayAssigned,
      closed: dayClosed,
    });
  }

  // CSAT statistics for the month
  const monthlyCSATTickets = tech.tickets.filter(ticket =>
    ticket.csatScore !== null &&
    ticket.csatSubmittedAt &&
    new Date(ticket.csatSubmittedAt) >= monthStart &&
    new Date(ticket.csatSubmittedAt) <= monthEnd,
  );

  const monthlyCSATCount = monthlyCSATTickets.length;
  const monthlyCSATAverage = monthlyCSATCount > 0
    ? monthlyCSATTickets.reduce((sum, t) => sum + (t.csatScore || 0), 0) / monthlyCSATCount
    : null;

  return {
    // Current snapshot
    openTicketCount: openTickets.length,
    parkedTicketCount: parkedCountOf(sets, tech.tickets),
    openOnlyCount,
    pendingCount,

    // Monthly totals
    monthlyTotalCreated,
    monthlySelfPicked,
    monthlyLogged,
    monthlyAppAssigned,
    monthlyAiAssigned,
    monthlyAutomationAssigned,
    monthlyAssigned,
    monthlyClosed,
    monthlyAutoHelpResolved,
    assigners,
    monthlyNetChange,

    // Daily averages
    avgTicketsPerDay,
    avgSelfPickedPerDay,
    avgClosedPerDay,

    // Breakdown
    dailyBreakdown,

    // Monthly tickets array (for filtering/search on frontend)
    monthlyTickets,

    loadLevel: getLoadLevel(openTickets.length),

    // CSAT statistics
    monthlyCSATCount,
    monthlyCSATAverage,
  };
}

/**
 * Calculate daily dashboard statistics
 * @param {Array} technicians - Array of technicians with tickets
 * @param {Date} dateStart - Start of date range
 * @param {Date} dateEnd - End of date range
 * @param {boolean} isViewingToday - Whether viewing current day
 * @returns {Object} Dashboard data with technician stats and totals
 */
export function calculateDailyDashboard(technicians, dateStart, dateEnd, isViewingToday = true, serviceAccountNames = [], statusSets = null) {
  const techsWithLoad = technicians.map(tech => {
    const stats = calculateTechnicianDailyStats(tech, dateStart, dateEnd, isViewingToday, serviceAccountNames, statusSets);

    return {
      id: tech.id,
      name: tech.name,
      email: tech.email,
      // No photoUrl (perf Phase 2C): the dashboard merges photos from the
      // shared, cached GET /api/tickets/meta/photos map.
      timezone: tech.timezone,
      ...stats,
    };
  });

  // Sort by load level and ticket count
  techsWithLoad.sort((a, b) => {
    const loadOrder = { light: 1, medium: 2, heavy: 3 };
    const loadDiff = loadOrder[a.loadLevel] - loadOrder[b.loadLevel];
    if (loadDiff !== 0) return loadDiff;
    return a.openTicketCount - b.openTicketCount;
  });

  // Calculate aggregate statistics
  const statistics = {
    totalTechnicians: techsWithLoad.length,
    totalTicketsToday: techsWithLoad.reduce((sum, t) => sum + t.totalTicketsToday, 0),
    openTicketsToday: techsWithLoad.reduce((sum, t) => sum + (t.openTicketCount || 0), 0),
    openOnlyCount: techsWithLoad.reduce((sum, t) => sum + (t.openOnlyCount || 0), 0),
    pendingCount: techsWithLoad.reduce((sum, t) => sum + (t.pendingCount || 0), 0),
    closedTicketsToday: techsWithLoad.reduce((sum, t) => sum + t.closedToday, 0),
    // Team line, never per person (Auto-help P1).
    autoHelpResolvedToday: techsWithLoad.reduce((sum, t) => sum + (t.autoHelpResolvedToday || 0), 0),
    selfPickedToday: techsWithLoad.reduce((sum, t) => sum + t.selfPickedToday, 0),
    loggedToday: techsWithLoad.reduce((sum, t) => sum + (t.loggedToday || 0), 0),
    appAssignedToday: techsWithLoad.reduce((sum, t) => sum + t.appAssignedToday, 0),
    aiAssignedToday: techsWithLoad.reduce((sum, t) => sum + (t.aiAssignedToday || 0), 0),
    automationAssignedToday: techsWithLoad.reduce((sum, t) => sum + (t.automationAssignedToday || 0), 0),
    lightLoad: techsWithLoad.filter(t => t.loadLevel === 'light').length,
    mediumLoad: techsWithLoad.filter(t => t.loadLevel === 'medium').length,
    heavyLoad: techsWithLoad.filter(t => t.loadLevel === 'heavy').length,
  };

  return {
    technicians: techsWithLoad,
    statistics,
  };
}

/**
 * Calculate weekly dashboard statistics
 * @param {Array} technicians - Array of technicians with tickets
 * @param {Date} weekStart - Monday of the week
 * @param {Date} weekEnd - Sunday of the week (end of day)
 * @param {string} timezone - Timezone for calculations
 * @returns {Object} Weekly dashboard data with aggregated stats
 */
export function calculateWeeklyDashboard(technicians, weekStart, weekEnd, timezone, serviceAccountNames = [], statusSets = null) {
  const techsWithWeeklyStats = technicians.map(tech => {
    const stats = calculateTechnicianWeeklyStats(tech, weekStart, weekEnd, timezone, serviceAccountNames, statusSets);

    return {
      id: tech.id,
      name: tech.name,
      email: tech.email,
      // No photoUrl (perf Phase 2C): the dashboard merges photos from the
      // shared, cached GET /api/tickets/meta/photos map.
      timezone: tech.timezone,
      ...stats,
    };
  });

  // Sort by load level and ticket count
  techsWithWeeklyStats.sort((a, b) => {
    const loadOrder = { light: 1, medium: 2, heavy: 3 };
    const loadDiff = loadOrder[a.loadLevel] - loadOrder[b.loadLevel];
    if (loadDiff !== 0) return loadDiff;
    return a.openTicketCount - b.openTicketCount;
  });

  // Calculate aggregate statistics
  const statistics = {
    totalTechnicians: techsWithWeeklyStats.length,
    weeklyTotalCreated: techsWithWeeklyStats.reduce((sum, t) => sum + t.weeklyTotalCreated, 0),
    weeklyOpen: techsWithWeeklyStats.reduce((sum, t) => sum + t.openTicketCount, 0),
    weeklyOpenOnly: techsWithWeeklyStats.reduce((sum, t) => sum + t.openOnlyCount, 0),
    weeklyPending: techsWithWeeklyStats.reduce((sum, t) => sum + t.pendingCount, 0),
    weeklyClosed: techsWithWeeklyStats.reduce((sum, t) => sum + t.weeklyClosed, 0),
    // Team line, never per person (Auto-help P1).
    weeklyAutoHelpResolved: techsWithWeeklyStats.reduce((sum, t) => sum + (t.weeklyAutoHelpResolved || 0), 0),
    weeklySelfPicked: techsWithWeeklyStats.reduce((sum, t) => sum + t.weeklySelfPicked, 0),
    weeklyLogged: techsWithWeeklyStats.reduce((sum, t) => sum + (t.weeklyLogged || 0), 0),
    weeklyAppAssigned: techsWithWeeklyStats.reduce((sum, t) => sum + t.weeklyAppAssigned, 0),
    weeklyAiAssigned: techsWithWeeklyStats.reduce((sum, t) => sum + (t.weeklyAiAssigned || 0), 0),
    weeklyAutomationAssigned: techsWithWeeklyStats.reduce((sum, t) => sum + (t.weeklyAutomationAssigned || 0), 0),
    weeklyAssigned: techsWithWeeklyStats.reduce((sum, t) => sum + t.weeklyAssigned, 0),
    weeklyNetChange: techsWithWeeklyStats.reduce((sum, t) => sum + t.weeklyNetChange, 0),
    avgTicketsPerTech: parseFloat((techsWithWeeklyStats.reduce((sum, t) => sum + t.weeklyTotalCreated, 0) / techsWithWeeklyStats.length).toFixed(1)),
    avgTicketsPerDay: parseFloat((techsWithWeeklyStats.reduce((sum, t) => sum + t.weeklyTotalCreated, 0) / 7).toFixed(1)),
    lightLoad: techsWithWeeklyStats.filter(t => t.loadLevel === 'light').length,
    mediumLoad: techsWithWeeklyStats.filter(t => t.loadLevel === 'medium').length,
    heavyLoad: techsWithWeeklyStats.filter(t => t.loadLevel === 'heavy').length,
  };

  return {
    technicians: techsWithWeeklyStats,
    statistics,
  };
}

/**
 * Calculate detailed technician statistics with categorized ticket lists
 * @param {Object} technician - Technician object with tickets array
 * @param {Date} rangeStart - Start of date range
 * @param {Date} rangeEnd - End of date range
 * @param {boolean} isViewingToday - Whether we're viewing current day
 * @returns {Object} Detailed statistics with categorized ticket lists
 */
export function calculateTechnicianDetail(technician, rangeStart, rangeEnd, isViewingToday = true, serviceAccountNames = [], statusSets = null) {
  const sets = setsOf(statusSets);
  // Get basic daily stats
  const stats = calculateTechnicianDailyStats(technician, rangeStart, rangeEnd, isViewingToday, serviceAccountNames, statusSets);

  // All currently open tickets (regardless of viewing mode)
  const openTickets = technician.tickets.filter(ticket =>
    isOpenWork(sets, ticket),
  );

  // Tickets assigned on the selected date (use firstAssignedAt)
  const ticketsOnDate = technician.tickets.filter(ticket => {
    const assignDate = ticket.firstAssignedAt
      ? new Date(ticket.firstAssignedAt)
      : new Date(ticket.createdAt);
    return assignDate >= rangeStart && assignDate <= rangeEnd;
  });

  // Closed tickets assigned on the selected date: the agent's closes only, so
  // the list and its count agree; Auto-help resolutions get their own list.
  const closedTicketsOnDate = ticketsOnDate.filter(ticket => isAgentClose(sets, ticket));
  const autoHelpResolvedTicketsOnDate = ticketsOnDate.filter(ticket => isAutoHelpClose(sets, ticket));

  const names = assignerNamesOf(serviceAccountNames);
  const kindOf = (ticket) => assignerKind(ticket, technician.name, names);

  // Taken by the technician on the selected date (open + closed): self-picks
  // and their own logged tickets; each row's badge tells the two apart.
  const tookItself = (t) => { const k = kindOf(t); return k === 'self' || k === 'logged'; };
  const selfPickedTicketsToday = ticketsOnDate.filter(tookItself);

  // Assigned by a person on the selected date (open + closed)
  const assignedTicketsToday = ticketsOnDate.filter((t) => kindOf(t) === 'person');

  // Currently open tickets separated by type
  const selfPickedOpenTickets = openTickets.filter(tookItself);

  const assignedOpenTickets = openTickets.filter((t) => !tookItself(t));

  return {
    // Basic info
    id: technician.id,
    name: technician.name,
    email: technician.email,
    photoUrl: technician.photoUrl,
    timezone: technician.timezone,
    workStartTime: technician.workStartTime || null,
    workEndTime: technician.workEndTime || null,
    isActive: technician.isActive,

    // Counts from daily stats
    openTicketCount: stats.openTicketCount,
    totalTicketsOnDate: ticketsOnDate.length,
    closedTicketsOnDateCount: closedTicketsOnDate.length,
    autoHelpResolvedOnDateCount: autoHelpResolvedTicketsOnDate.length,
    selfPickedOnDate: stats.selfPickedToday,
    loggedOnDate: stats.loggedToday,
    appAssignedOnDate: stats.appAssignedToday,
    aiAssignedOnDate: stats.aiAssignedToday,
    assignedOnDate: stats.assignedToday,
    loadLevel: stats.loadLevel,

    // Categorized ticket lists
    openTickets,
    ticketsOnDate,
    closedTicketsOnDate,
    autoHelpResolvedTicketsOnDate,
    selfPickedTickets: selfPickedTicketsToday,
    assignedTickets: assignedTicketsToday,
    selfPickedOpenTickets,
    assignedOpenTickets,
  };
}

/**
 * Calculate monthly dashboard statistics with daily breakdown
 * @param {Array} technicians - Array of technicians with tickets
 * @param {Date} monthStartDate - First day of the month (Date object)
 * @param {Date} monthEndDate - Last day of the month (Date object)
 * @param {string} timezone - Timezone identifier (e.g. America/Vancouver)
 * @returns {Object} Monthly dashboard data with daily breakdown & aggregates
 */
export function calculateMonthlyDashboard(technicians, monthStartDate, monthEndDate, timezone, serviceAccountNames = [], statusSets = null) {
  const daysInMonth = new Date(monthStartDate.getFullYear(), monthStartDate.getMonth() + 1, 0).getDate();

  const monthStartString = formatDateInTimezone(monthStartDate, timezone);
  const monthEndString = formatDateInTimezone(monthEndDate, timezone);

  const dailyBreakdown = [];

  let monthTotal = 0;
  let monthSelfPicked = 0;
  let monthLogged = 0;
  let monthAppAssigned = 0;
  let monthAiAssigned = 0;
  let monthAutomationAssigned = 0;
  let monthAssigned = 0;
  let monthClosed = 0;
  let monthAutoHelpResolved = 0;
  let monthCSAT = 0;

  for (let dayOffset = 0; dayOffset < daysInMonth; dayOffset += 1) {
    const currentDate = new Date(monthStartDate);
    currentDate.setDate(monthStartDate.getDate() + dayOffset);
    currentDate.setHours(12, 0, 0, 0);

    const { start: dayStart, end: dayEnd } = getTodayRange(timezone, currentDate);

    let dayTotal = 0;
    let daySelf = 0;
    let dayLogged = 0;
    let dayAppAssigned = 0;
    let dayAiAssigned = 0;
    let dayAutomationAssigned = 0;
    let dayAssigned = 0;
    let dayClosed = 0;
    let dayAutoHelpResolved = 0;
    let dayCSAT = 0;

    const techniciansForDay = [];

    technicians.forEach((tech) => {
      const stats = calculateTechnicianDailyStats(tech, dayStart, dayEnd, false, serviceAccountNames, statusSets);

      if (stats.totalTicketsToday > 0) {
        techniciansForDay.push({
          technicianId: tech.id,
          technicianName: tech.name,
          total: stats.totalTicketsToday,
          selfPicked: stats.selfPickedToday,
          logged: stats.loggedToday,
          appAssigned: stats.appAssignedToday,
          assigned: stats.assignedToday,
          closed: stats.closedToday,
          csatCount: stats.csatCount || 0,
        });
      }

      dayTotal += stats.totalTicketsToday;
      daySelf += stats.selfPickedToday;
      dayLogged += stats.loggedToday;
      dayAppAssigned += stats.appAssignedToday;
      dayAiAssigned += stats.aiAssignedToday;
      dayAutomationAssigned += stats.automationAssignedToday;
      dayAssigned += stats.assignedToday;
      dayClosed += stats.closedToday;
      dayAutoHelpResolved += stats.autoHelpResolvedToday || 0;
      dayCSAT += stats.csatCount || 0;
    });

    monthTotal += dayTotal;
    monthSelfPicked += daySelf;
    monthLogged += dayLogged;
    monthAppAssigned += dayAppAssigned;
    monthAiAssigned += dayAiAssigned;
    monthAutomationAssigned += dayAutomationAssigned;
    monthAssigned += dayAssigned;
    monthClosed += dayClosed;
    monthAutoHelpResolved += dayAutoHelpResolved;
    monthCSAT += dayCSAT;

    dailyBreakdown.push({
      date: formatDateInTimezone(dayStart, timezone),
      dayOfMonth: dayOffset + 1,
      dayOfWeek: dayStart.getDay(),
      total: dayTotal,
      selfPicked: daySelf,
      logged: dayLogged,
      appAssigned: dayAppAssigned,
      aiAssigned: dayAiAssigned,
      automationAssigned: dayAutomationAssigned,
      assigned: dayAssigned,
      closed: dayClosed,
      autoHelpResolved: dayAutoHelpResolved,
      csatCount: dayCSAT,
      technicians: techniciansForDay,
    });
  }

  const statistics = {
    monthTotal,
    monthSelfPicked,
    monthLogged,
    monthAppAssigned,
    monthAiAssigned,
    monthAutomationAssigned,
    monthAssigned,
    monthClosed,
    // Team line, never per person (Auto-help P1).
    monthAutoHelpResolved,
    monthCSAT,
  };

  return {
    monthStart: monthStartString,
    monthEnd: monthEndString,
    daysInMonth,
    statistics,
    dailyBreakdown,
  };
}

export default {
  calculateTechnicianDailyStats,
  calculateTechnicianWeeklyStats,
  calculateDailyDashboard,
  calculateWeeklyDashboard,
  calculateTechnicianDetail,
  calculateMonthlyDashboard,
};
