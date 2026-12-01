import { startOfMonth, startOfWeek, startOfYear } from 'date-fns';
import { fromZonedTime, toZonedTime } from 'date-fns-tz';

/**
 * Calendar-period starts in a WORKSPACE timezone (Mega 08-23 Phase FC).
 *
 * Boundary convention (deliberate): the created_week/month/year quick-filter
 * segments cut on the workspace's wall clock (Workspace.defaultTimezone) —
 * "this week" starts Monday 00:00 *workspace time*, not server time. This
 * consciously diverges from the older due_today endOfDay convention
 * (server-local setHours(23,59,59,999)): due dates are short-horizon and the
 * few-hour skew washes out, but a week/month/year boundary cut on the UTC
 * server clock would misfile up to 8 hours of tickets for a Pacific
 * workspace. Same toZonedTime/fromZonedTime pattern queueStatsService uses
 * for business-hours windows.
 *
 * Mechanics: shift `now` into the zone's wall clock (toZonedTime), take the
 * calendar boundary there (date-fns, weeks start Monday), then convert that
 * wall-clock instant back to UTC (fromZonedTime) for the DB comparison.
 */
function zonedBoundary(now, timezone, startOfFn) {
  const zonedNow = toZonedTime(now, timezone);
  return fromZonedTime(startOfFn(zonedNow), timezone);
}

/** UTC instant of Monday 00:00 of the current week in `timezone`. */
export function zonedStartOfWeek(now, timezone) {
  return zonedBoundary(now, timezone, (d) => startOfWeek(d, { weekStartsOn: 1 }));
}

/** UTC instant of the 1st 00:00 of the current month in `timezone`. */
export function zonedStartOfMonth(now, timezone) {
  return zonedBoundary(now, timezone, startOfMonth);
}

/** UTC instant of Jan 1 00:00 of the current year in `timezone`. */
export function zonedStartOfYear(now, timezone) {
  return zonedBoundary(now, timezone, startOfYear);
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** True for a bare calendar date 'YYYY-MM-DD' (no time part). */
export function isDateOnly(value) {
  return DATE_ONLY.test(String(value ?? '').trim());
}

/**
 * QA 11-30 #3: a date-only filter bound means that calendar day on the
 * WORKSPACE wall clock. Start = 00:00:00.000 of `ymd` in `timezone`, end =
 * 23:59:59.999 of it, both as UTC instants (DST-safe: fromZonedTime resolves
 * the offset in force on that day). null for anything that is not a real
 * 'YYYY-MM-DD' date.
 */
export function zonedDayStart(ymd, timezone = 'America/Vancouver') {
  return zonedWallTime(ymd, '00:00:00.000', timezone);
}

export function zonedDayEnd(ymd, timezone = 'America/Vancouver') {
  return zonedWallTime(ymd, '23:59:59.999', timezone);
}

function zonedWallTime(ymd, time, timezone) {
  const day = String(ymd ?? '').trim();
  if (!DATE_ONLY.test(day)) return null;
  // Reject impossible dates ('2026-02-30') rather than letting them roll over.
  const probe = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(probe.getTime()) || probe.toISOString().slice(0, 10) !== day) return null;
  try {
    const at = fromZonedTime(`${day}T${time}`, timezone || 'America/Vancouver');
    return Number.isNaN(at.getTime()) ? null : at;
  } catch {
    return null;
  }
}
