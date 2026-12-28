import { Prisma } from '@prisma/client';
import { formatInTimeZone, toZonedTime } from 'date-fns-tz';
import logger from '../utils/logger.js';
import llmConfigService from './llmConfigService.js';
import { getDateColumnMonthDay, getLocalDateBounds } from '../utils/timezone.js';
import prisma from './prisma.js';

/**
 * Availability Service
 * Manages business hours, holidays, and calculates ETA based on queue stats
 */
class AvailabilityService {
  /**
   * Initialize default business hours (Mon-Fri, 9am-5pm PST)
   */
  async initializeDefaultBusinessHours(workspaceId = 1) {
    const existingHours = await prisma.businessHour.count({
      where: { workspaceId },
    });
    if (existingHours > 0) {
      logger.debug('Business hours already configured', { workspaceId });
      return;
    }

    logger.info('Initializing default business hours', { workspaceId });

    // Monday to Friday, 9am to 5pm
    const businessDays = [1, 2, 3, 4, 5];
    const defaultHours = businessDays.map(day => ({
      dayOfWeek: day,
      startTime: '09:00',
      endTime: '17:00',
      isEnabled: true,
      timezone: 'America/Vancouver',
      workspaceId,
    }));

    await prisma.businessHour.createMany({
      data: defaultHours,
    });

    logger.info('Default business hours created', { workspaceId });
  }

  /**
   * Get all business hours
   */
  async getBusinessHours(workspaceId) {
    return await prisma.businessHour.findMany({
      where: { workspaceId },
      orderBy: { dayOfWeek: 'asc' },
    });
  }

  /**
   * Update business hours
   */
  async updateBusinessHours(hours, workspaceId) {
    await prisma.businessHour.deleteMany({
      where: { workspaceId },
    });

    if (hours && hours.length > 0) {
      const rows = hours.map((h) => {
        const { id, workspaceId: wsId, ...rest } = h; // eslint-disable-line no-unused-vars
        return { ...rest, workspaceId };
      });
      await prisma.businessHour.createMany({
        data: rows,
      });
    }

    logger.info('Business hours updated', { workspaceId });
  }

  /**
   * Check if a given date/time falls within business hours
   * @param {Date} dateTime - The date/time to check
   * @param {string} timezone - The timezone to use (default: America/Vancouver)
   * @param {number|null} workspaceId - When set, scope business hours and holidays to this workspace
   * @returns {Promise<{isBusinessHours: boolean, reason: string}>}
   */
  async isBusinessHours(dateTime = new Date(), timezone = 'America/Vancouver', workspaceId = null) {
    const date = new Date(dateTime);
    const zoned = toZonedTime(date, timezone);
    const dayOfWeek = zoned.getDay(); // 0=Sunday, 6=Saturday

    // Check if it's a holiday
    const isHoliday = await this.isHoliday(date, timezone, workspaceId);
    if (isHoliday.isHoliday) {
      return {
        isBusinessHours: false,
        reason: `Holiday: ${isHoliday.name}`,
      };
    }

    const businessWhere = {
      dayOfWeek,
      isEnabled: true,
      ...(workspaceId !== null ? { workspaceId } : {}),
    };

    // Get business hours for this day of week
    const businessHour = await prisma.businessHour.findFirst({
      where: businessWhere,
    });

    if (!businessHour) {
      return {
        isBusinessHours: false,
        reason: 'No business hours configured for this day',
      };
    }

    // Parse time (HH:MM format)
    const currentHour = zoned.getHours();
    const currentMinute = zoned.getMinutes();
    const currentTimeMinutes = currentHour * 60 + currentMinute;

    const [startHour, startMinute] = businessHour.startTime.split(':').map(Number);
    const startTimeMinutes = startHour * 60 + startMinute;

    const [endHour, endMinute] = businessHour.endTime.split(':').map(Number);
    const endTimeMinutes = endHour * 60 + endMinute;

    const isWithinHours = currentTimeMinutes >= startTimeMinutes && currentTimeMinutes < endTimeMinutes;

    return {
      isBusinessHours: isWithinHours,
      reason: isWithinHours
        ? 'Within business hours'
        : `Outside business hours (${businessHour.startTime} - ${businessHour.endTime})`,
    };
  }

  /**
   * Get next business day/time
   * @param {Date} fromDate - Starting date
   * @param {string} timezone - The timezone to use (default: America/Vancouver)
   * @param {number|null} workspaceId - When set, scope business hours and holidays
   * @returns {Promise<{nextBusinessTime: Date, reason: string}>}
   */
  async getNextBusinessTime(fromDate = new Date(), timezone = 'America/Vancouver', workspaceId = null) {
    const date = new Date(fromDate);
    const maxDaysToCheck = 14; // Check up to 2 weeks ahead
    let daysChecked = 0;

    const businessHours = workspaceId !== null
      ? await this.getBusinessHours(workspaceId)
      : await prisma.businessHour.findMany({
        orderBy: { dayOfWeek: 'asc' },
      });
    const enabledDays = new Set(businessHours.filter(h => h.isEnabled).map(h => h.dayOfWeek));

    while (daysChecked < maxDaysToCheck) {
      const zoned = toZonedTime(date, timezone);
      const dayOfWeek = zoned.getDay();

      // Check if this day has business hours
      if (enabledDays.has(dayOfWeek)) {
        const isHoliday = await this.isHoliday(date, timezone, workspaceId);
        if (!isHoliday.isHoliday) {
          // Found a business day
          const businessHour = businessHours.find(h => h.dayOfWeek === dayOfWeek);
          const dateStr = formatInTimeZone(date, timezone, 'yyyy-MM-dd');
          const offset = formatInTimeZone(new Date(`${dateStr}T12:00:00Z`), timezone, 'XXX');

          const startLocalIso = `${dateStr}T${businessHour.startTime}:00${offset}`;
          const endLocalIso = `${dateStr}T${businessHour.endTime}:00${offset}`;

          const startUtc = new Date(startLocalIso);
          const endUtc = new Date(endLocalIso);

          // If we're checking "today", ensure nextBusinessTime is in the future.
          // - Before open: return today's open time
          // - After close: skip to next day
          const isSameLocalDay =
            formatInTimeZone(date, timezone, 'yyyy-MM-dd') === formatInTimeZone(fromDate, timezone, 'yyyy-MM-dd');

          if (isSameLocalDay && new Date(fromDate) >= endUtc) {
            // Past closing time for today in this timezone; continue to next day.
          } else {
            const nextBusinessTime = isSameLocalDay && new Date(fromDate) > startUtc ? startUtc : startUtc;
            return {
              nextBusinessTime,
              reason: `Next business hours start at ${businessHour.startTime}`,
            };
          }
        }
      }

      // Move to next day
      date.setDate(date.getDate() + 1);
      date.setHours(0, 0, 0, 0);
      daysChecked++;
    }

    // Fallback
    return {
      nextBusinessTime: new Date(fromDate.getTime() + 24 * 60 * 60 * 1000),
      reason: 'Unable to determine next business time',
    };
  }

  /**
   * Get all holidays (optionally scoped: workspace-specific plus shared rows where workspaceId is null)
   */
  async getHolidays(workspaceId = null) {
    const where = workspaceId !== null
      ? {
        OR: [
          { workspaceId },
          { workspaceId: null },
        ],
      }
      : undefined;

    return await prisma.holiday.findMany({
      ...(where ? { where } : {}),
      orderBy: { date: 'asc' },
    });
  }

  /**
   * Add a holiday
   */
  async addHoliday(holiday, workspaceId = null) {
    const data = { ...holiday };
    if (workspaceId !== null) {
      data.workspaceId = workspaceId;
    }
    return await prisma.holiday.create({
      data,
    });
  }

  /**
   * Update a holiday
   */
  async updateHoliday(id, holiday) {
    return await prisma.holiday.update({
      where: { id },
      data: holiday,
    });
  }

  /**
   * Delete a holiday
   */
  async deleteHoliday(id) {
    return await prisma.holiday.delete({
      where: { id },
    });
  }

  /**
   * Check if a given date is a holiday
   * @param {Date} date - The date to check
   * @param {string} timezone - The timezone to use (default: America/Vancouver)
   * @param {number|null} workspaceId - When set, include shared holidays (workspaceId null) and this workspace's holidays
   * @returns {Promise<{isHoliday: boolean, name: string|null}>}
   */
  async isHoliday(date, timezone = 'America/Vancouver', workspaceId = null) {
    const checkDate = new Date(date);

    // Holiday.date is a @db.Date column (PostgreSQL DATE), stored as midnight UTC.
    // Use getLocalDateBounds to produce UTC-midnight boundaries that match DATE values.
    const { start, end } = getLocalDateBounds(timezone, checkDate);

    const workspaceScope = workspaceId !== null
      ? {
        OR: [
          { workspaceId },
          { workspaceId: null },
        ],
      }
      : {};

    // Check for exact date match (non-recurring holidays stored as a DATE)
    const exactHoliday = await prisma.holiday.findFirst({
      where: {
        isEnabled: true,
        isRecurring: false,
        date: {
          gte: start,
          lte: end,
        },
        ...workspaceScope,
      },
      orderBy: { date: 'asc' },
    });

    if (exactHoliday) {
      return { isHoliday: true, name: exactHoliday.name };
    }

    // Check for recurring holidays (same month and day in the target timezone)
    const targetMonthDay = formatInTimeZone(checkDate, timezone, 'MM-dd');
    const recurringHolidays = await prisma.holiday.findMany({
      where: {
        isEnabled: true,
        isRecurring: true,
        ...workspaceScope,
      },
      select: {
        name: true,
        date: true,
      },
    });

    const matchedRecurring = recurringHolidays.find((h) => {
      const holidayMonthDay = getDateColumnMonthDay(h.date);
      return holidayMonthDay === targetMonthDay;
    });

    if (matchedRecurring) {
      return { isHoliday: true, name: matchedRecurring.name };
    }

    return { isHoliday: false, name: null };
  }

  /**
   * Calculate ETA based on queue stats and availability
   * @param {Object} stats - Queue statistics
   * @returns {Promise<{estimatedMinutes: number, reason: string}>}
   */
  async calculateETA(stats = {}) {
    const now = new Date();
    const timezone = stats.timezone || 'America/Vancouver';
    const workspaceId = stats.workspaceId ?? null;
    const ticketsArrivedSoFarToday = stats.ticketsArrivedSoFarToday ?? stats.todayTicketCount ?? 0;
    const recentOpenBacklog = stats.recentOpenBacklog ?? stats.openTicketCount ?? 0;
    const activeAgentCount = stats.activeAgentCount ?? 1;
    const minutesSinceBusinessStart = stats.minutesSinceBusinessStart ?? 0;

    const llmConfig = await llmConfigService.getPublishedConfig(workspaceId);
    const baseMinutes = llmConfig.baseResponseMinutes || 30;
    const perTicketDelay = llmConfig.perTicketDelayMinutes || 10;

    // Check if we're in business hours
    const availabilityCheck = await this.isBusinessHours(now, timezone, workspaceId);

    if (!availabilityCheck.isBusinessHours) {
      const nextBusiness = await this.getNextBusinessTime(now, timezone, workspaceId);
      const minutesUntilOpen = Math.ceil((nextBusiness.nextBusinessTime - now) / (1000 * 60));

      return {
        estimatedMinutes: minutesUntilOpen + baseMinutes,
        reason: `Outside business hours. ${nextBusiness.reason}. Base response time after opening: ~${baseMinutes} minutes`,
        isAfterHours: true,
        nextBusinessTime: nextBusiness.nextBusinessTime,
      };
    }

    // Hybrid intraday-first model:
    // - Primary: tickets arrived so far this business day (intraday pressure)
    // - Secondary: recent open backlog (stale-filtered upstream; we cap/weight it)
    // - Early-day fallback: blend towards observed baseline from recent tickets (if available)
    const agentFactor = Math.max(1, activeAgentCount);

    const intradayPerAgent = ticketsArrivedSoFarToday / agentFactor;
    const intradayMinutes = baseMinutes + intradayPerAgent * perTicketDelay;

    const backlogPerAgent = recentOpenBacklog / agentFactor;
    const backlogWeight = 0.25;
    const backlogCapTicketsPerAgent = 10;
    const backlogMinutes = Math.min(backlogPerAgent, backlogCapTicketsPerAgent) * perTicketDelay * backlogWeight;

    const currentEstimate = intradayMinutes + backlogMinutes;

    // Baseline median time-to-first-public-agent-reply (minutes) from last ~14 days.
    // If unavailable, fall back to baseMinutes.
    const baselineMinutes = await this._getBaselineFirstPublicReplyMinutes({
      lookbackDays: 14,
      workspaceId,
    });

    const minMinutesSinceOpenForIntraday = 60;
    const minTicketsForIntraday = 5;
    const sampleIsSparse = minutesSinceBusinessStart < minMinutesSinceOpenForIntraday || ticketsArrivedSoFarToday < minTicketsForIntraday;

    const blended = sampleIsSparse
      ? 0.6 * baselineMinutes + 0.4 * currentEstimate
      : currentEstimate;

    const estimatedMinutes = Math.max(
      1,
      Math.ceil(blended),
    );

    return {
      estimatedMinutes,
      reason: sampleIsSparse
        ? `Early-day blend. Today arrivals: ${ticketsArrivedSoFarToday}, recent open backlog (<=3d): ${recentOpenBacklog}, agents: ${activeAgentCount}, baseline: ~${Math.round(baselineMinutes)}m`
        : `Today arrivals: ${ticketsArrivedSoFarToday}, recent open backlog (<=3d): ${recentOpenBacklog}, agents: ${activeAgentCount}`,
      isAfterHours: false,
      nextBusinessTime: null,
    };
  }

  async _getBaselineFirstPublicReplyMinutes({ lookbackDays = 14, workspaceId = null } = {}) {
    const now = new Date();
    const cutoff = new Date(now);
    cutoff.setDate(cutoff.getDate() - lookbackDays);

    try {
      // Postgres: compute median minutes between created_at and first_public_agent_reply_at.
      const rows = await prisma.$queryRaw`
        SELECT
          percentile_cont(0.5) WITHIN GROUP (
            ORDER BY EXTRACT(EPOCH FROM ("first_public_agent_reply_at" - "created_at")) / 60.0
          ) AS median_minutes
        FROM "tickets"
        WHERE
          "first_public_agent_reply_at" IS NOT NULL
          AND "created_at" >= ${cutoff}
          AND "first_public_agent_reply_at" >= "created_at"
          ${workspaceId !== null ? Prisma.sql`AND "workspace_id" = ${workspaceId}` : Prisma.empty}
      `;

      const median = rows?.[0]?.median_minutes;
      const parsed = typeof median === 'number' ? median : median ? Number(median) : null;
      if (!parsed || Number.isNaN(parsed) || parsed <= 0) return 30;

      // Keep baseline within sane bounds to avoid weird spikes
      return Math.max(5, Math.min(240, parsed));
    } catch (error) {
      logger.debug('Baseline query failed; falling back to defaults', { error: error.message });
      return 30;
    }
  }

  /**
   * The Canadian statutory calendar for one year (Phase HD, QA 08-25 #3).
   * Every date is a UTC-midnight instant (`Date.UTC`) — the `holidays.date`
   * column is a PostgreSQL DATE that Prisma represents as UTC midnight, so
   * a server-local `new Date(y, m, d)` on a non-UTC box drifted a day.
   * Floating rules: Family Day = 3rd Mon Feb (BC/ON/AB/SK), Victoria Day =
   * Mon before May 25, Civic = 1st Mon Aug (BC Day is the same date),
   * Labour Day = 1st Mon Sep, Thanksgiving = 2nd Mon Oct.
   */
  canadianHolidaysForYear(year) {
    return [
      { name: 'New Year\'s Day', date: utcDate(year, 0, 1), isRecurring: true, country: 'CA' },
      { name: 'Family Day', date: this.getNthDayOfMonth(year, 1, 1, 3), isRecurring: false, country: 'CA' },
      { name: 'Good Friday', date: this.getGoodFriday(year), isRecurring: false, country: 'CA' },
      { name: 'Victoria Day', date: this.getVictoriaDay(year), isRecurring: false, country: 'CA' },
      { name: 'Canada Day', date: utcDate(year, 6, 1), isRecurring: true, country: 'CA' },
      { name: 'Civic Holiday', date: this.getNthDayOfMonth(year, 7, 1, 1), isRecurring: false, country: 'CA' },
      { name: 'Labour Day', date: this.getNthDayOfMonth(year, 8, 1, 1), isRecurring: false, country: 'CA' },
      { name: 'Truth and Reconciliation', date: utcDate(year, 8, 30), isRecurring: true, country: 'CA' },
      { name: 'Thanksgiving', date: this.getNthDayOfMonth(year, 9, 1, 2), isRecurring: false, country: 'CA' },
      { name: 'Remembrance Day', date: utcDate(year, 10, 11), isRecurring: true, country: 'CA' },
      { name: 'Christmas Day', date: utcDate(year, 11, 25), isRecurring: true, country: 'CA' },
      { name: 'Boxing Day', date: utcDate(year, 11, 26), isRecurring: true, country: 'CA' },
    ];
  }

  /**
   * The days off "in lieu" for one year (28 Dec 2026: Boxing Day fell on a
   * Saturday, the company closed on the Monday, and Ticket Pulse worked on).
   * A holiday on a Saturday or Sunday is observed on the next weekday that is
   * not a holiday itself, taken in date order: Christmas on a Saturday gives
   * Monday 27 and Boxing Day Tuesday 28. Each is a plain dated row, so every
   * reader of the holidays table closes that day without knowing the rule.
   */
  observedHolidaysForYear(year) {
    const holidays = this.canadianHolidaysForYear(year);
    const taken = new Set(holidays.map((h) => h.date.getTime()));
    const isWeekend = (d) => d.getUTCDay() === 0 || d.getUTCDay() === 6;
    const observed = [];
    for (const h of [...holidays].sort((a, b) => a.date - b.date)) {
      if (!isWeekend(h.date)) continue;
      const day = new Date(h.date);
      while (isWeekend(day) || taken.has(day.getTime())) day.setUTCDate(day.getUTCDate() + 1);
      taken.add(day.getTime());
      observed.push({ of: h.name, holiday: { name: `${h.name} (observed)`, date: day, isRecurring: false, country: h.country } });
    }
    return observed;
  }

  /**
   * Load common Canadian holidays for ONE year, with their observed days.
   * A row that was turned off counts as present, so it stays off; a holiday
   * that is off gets no observed day. Idempotent: an exact
   * (name, date) match in scope is skipped, and a RECURRING holiday that
   * already exists under the same name (any year) is skipped too — a
   * recurring row matches on month-day, so a second "Canada Day" row would
   * only clutter the settings list. Returns counts so callers (route, UI
   * toast, auto-load) can report honestly.
   * @returns {Promise<{year:number, created:number, skipped:number, createdNames:string[]}>}
   */
  async loadCanadianHolidays(year = new Date().getUTCFullYear(), workspaceId = null) {
    const holidays = this.canadianHolidaysForYear(year);

    // Company-wide load (workspaceId null) dedupes against company-wide rows
    // only — a workspace-only copy must not stop the shared row from being
    // created, or every other workspace would miss that holiday.
    const dedupScope = workspaceId !== null
      ? {
        OR: [
          { workspaceId },
          { workspaceId: null },
        ],
      }
      : { workspaceId: null };

    let created = 0;
    let skipped = 0;
    const createdNames = [];
    const turnedOff = new Set();
    for (const holiday of holidays) {
      const existing = await prisma.holiday.findFirst({
        where: {
          name: holiday.name,
          ...(holiday.isRecurring ? { isRecurring: true } : { date: holiday.date }),
          ...dedupScope,
        },
      });

      if (existing) {
        skipped += 1;
        if (existing.isEnabled === false) turnedOff.add(holiday.name);
      } else {
        await this.addHoliday(holiday, workspaceId);
        created += 1;
        createdNames.push(holiday.name);
      }
    }

    for (const { of, holiday } of this.observedHolidaysForYear(year)) {
      if (turnedOff.has(of)) continue;
      // Any dated row on that day will do: somebody may have added it by hand under another name.
      const existing = await prisma.holiday.findFirst({ where: { date: holiday.date, isRecurring: false, ...dedupScope } });
      if (existing) {
        skipped += 1;
      } else {
        await this.addHoliday(holiday, workspaceId);
        created += 1;
        createdNames.push(holiday.name);
      }
    }

    logger.info(`Loaded Canadian holidays for ${year}: ${created} created, ${skipped} already present`, { workspaceId });
    return { year, created, skipped, createdNames };
  }

  /**
   * Multi-year variant (default: this year + next) used by the route and the
   * yearly auto-load. Years are deduped, sorted and capped to a sane window.
   * @returns {Promise<{years:number[], created:number, skipped:number, perYear:Array}>}
   */
  async loadCanadianHolidaysForYears(years = null, workspaceId = null) {
    const targetYears = normalizeHolidayYears(years);
    const perYear = [];
    let created = 0;
    let skipped = 0;
    for (const year of targetYears) {
      const result = await this.loadCanadianHolidays(year, workspaceId);
      perYear.push(result);
      created += result.created;
      skipped += result.skipped;
    }
    return { years: targetYears, created, skipped, perYear };
  }

  /**
   * Helper: Get nth occurrence of a day in a month (UTC calendar)
   * @param {number} year
   * @param {number} month - 0-indexed
   * @param {number} dayOfWeek - 0=Sunday
   * @param {number} occurrence - 1st, 2nd, etc.
   */
  getNthDayOfMonth(year, month, dayOfWeek, occurrence) {
    const date = utcDate(year, month, 1);
    let count = 0;

    while (date.getUTCMonth() === month) {
      if (date.getUTCDay() === dayOfWeek) {
        count++;
        if (count === occurrence) {
          return new Date(date);
        }
      }
      date.setUTCDate(date.getUTCDate() + 1);
    }

    return null;
  }

  /**
   * Calculate Easter Sunday using the Anonymous Gregorian algorithm,
   * then return Good Friday (2 days before).
   */
  getGoodFriday(year) {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31) - 1;
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    const easter = utcDate(year, month, day);
    easter.setUTCDate(easter.getUTCDate() - 2);
    return easter;
  }

  /**
   * Victoria Day: Monday before May 25 (UTC calendar).
   */
  getVictoriaDay(year) {
    const may25 = utcDate(year, 4, 25);
    const dayOfWeek = may25.getUTCDay();
    const daysBack = dayOfWeek === 0 ? 6 : (dayOfWeek === 1 ? 7 : dayOfWeek - 1);
    return utcDate(year, 4, 25 - daysBack);
  }
}

/** UTC-midnight instant for a calendar date — timezone-independent. */
function utcDate(year, month, day) {
  return new Date(Date.UTC(year, month, day));
}

export const MAX_HOLIDAY_LOAD_YEARS = 5;

/**
 * Accepts a number, an array of numbers/strings, or nothing → sorted unique
 * integer years within 2000-2100, capped at MAX_HOLIDAY_LOAD_YEARS. Nothing
 * valid → [thisYear, thisYear + 1] (the "keep next year ready" default that
 * Phase HD introduced so Labour Day never goes missing again).
 */
export function normalizeHolidayYears(input) {
  const thisYear = new Date().getUTCFullYear();
  const raw = input === null || input === undefined
    ? []
    : (Array.isArray(input) ? input : [input]);
  const years = [...new Set(raw
    .map((value) => Number.parseInt(value, 10))
    .filter((year) => Number.isInteger(year) && year >= 2000 && year <= 2100))]
    .sort((a, b) => a - b)
    .slice(0, MAX_HOLIDAY_LOAD_YEARS);
  return years.length > 0 ? years : [thisYear, thisYear + 1];
}

export default new AvailabilityService();

