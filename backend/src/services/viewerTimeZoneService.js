/**
 * The time zone a person reads ticket times in (QA 12-17 #1: "the time zone
 * should follow the agent when they travel").
 *
 * Order:
 *   1. their own choice ("Time zone" in the account menu): a zone they picked
 *      — `ui.timeZone` in user_preferences, the newest row across workspaces,
 *      so it follows them from one workspace to another;
 *   2. Automatic (the default): an approved Vacation Pulse booking that covers
 *      today and names a place — the office of a site visit (its time zone),
 *      or a "where" text naming a known city — "your trip to Halifax";
 *      a booking with no usable place is skipped;
 *   3. their technician profile zone. The browser decides the rest on the
 *      page (ticketDates.viewerTimeZone: the 'America/Vancouver' column
 *      default gives way to a browser that says otherwise; no profile → the
 *      browser's zone).
 *
 * Read-only; every lookup fails soft (a read error skips that step).
 */
import { resolveRequesterTimezone } from './assignmentTimezoneFit/requesterTimezone.js';

export const TIME_ZONE_PREF_KEY = 'ui.timeZone';
export const TIME_ZONE_AUTO = 'auto';
const PACIFIC = 'America/Vancouver';

export function isValidTimeZone(zone) {
  if (!zone || typeof zone !== 'string' || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(0);
    return true;
  } catch {
    return false;
  }
}

/** 'auto' or an IANA zone — what the preference may hold. */
export function isValidTimeZonePreference(value) {
  return value === TIME_ZONE_AUTO || isValidTimeZone(value);
}

/** 'YYYY-MM-DD' for `now` read in `zone` (falls back to Pacific). */
export function dayKeyIn(zone, now = new Date()) {
  const tz = isValidTimeZone(zone) ? zone : PACIFIC;
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)) parts[p.type] = p.value;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

const dayOf = (value) => {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};

/**
 * The zone of one booking's place, or null: the office's zone, else a known
 * city named in the "where" text (the same city table the assigner uses for
 * requesters).
 */
export function zoneOfBookingPlace(booking) {
  const office = booking?.siteOffice;
  if (office && isValidTimeZone(office.timezone)) return { zone: office.timezone, place: String(office.name || '').trim() || null };
  const where = String(booking?.siteLocation || '').trim();
  if (!where) return null;
  const hit = resolveRequesterTimezone({ entraCity: where, entraOfficeLocation: where });
  if (!hit || !isValidTimeZone(hit.timezone) || hit.source === 'freshservice_default') return null;
  return { zone: hit.timezone, place: where };
}

/**
 * Pure: the first approved booking covering `todayKey` whose place has a known
 * zone. `bookings` newest first. Ended, future, unapproved and place-less
 * bookings are skipped.
 */
export function pickTripZone(bookings, todayKey) {
  for (const b of Array.isArray(bookings) ? bookings : []) {
    if (String(b?.status || '').toLowerCase() !== 'approved') continue;
    const start = dayOf(b.startDate);
    const end = dayOf(b.endDate) || start;
    if (!start || start > todayKey || end < todayKey) continue;
    const hit = zoneOfBookingPlace(b);
    if (hit) return hit;
  }
  return null;
}

/** The person's own choice, user-wide: the newest `ui.timeZone` row across workspaces. */
export async function readTimeZonePreference(prisma, email) {
  if (!email) return null;
  try {
    const row = await prisma.userPreference.findFirst({
      where: { ownerEmail: String(email).toLowerCase(), key: TIME_ZONE_PREF_KEY },
      orderBy: { updatedAt: 'desc' },
      select: { value: true },
    });
    return isValidTimeZonePreference(row?.value) ? row.value : null;
  } catch {
    return null;
  }
}

async function findTrip(prisma, { email, technicianId, todayKey }) {
  const today = new Date(`${todayKey}T00:00:00.000Z`);
  try {
    const bookings = await prisma.avRequest.findMany({
      where: {
        email: { equals: String(email).toLowerCase(), mode: 'insensitive' },
        status: 'approved',
        startDate: { lte: today },
        endDate: { gte: today },
        OR: [{ siteOfficeId: { not: null } }, { siteLocation: { not: null } }],
      },
      select: {
        status: true, startDate: true, endDate: true, siteLocation: true,
        siteOffice: { select: { name: true, timezone: true } },
      },
      orderBy: { startDate: 'desc' },
      take: 5,
    });
    const hit = pickTripZone(bookings, todayKey);
    if (hit) return hit;
  } catch { /* skip this step */ }
  // A site visit known only from the dashboard rows (imported from Vacation
  // Tracker, office filled in later): the row carries the office's zone.
  if (!technicianId) return null;
  try {
    const row = await prisma.technicianLeave.findFirst({
      where: { technicianId, leaveDate: today, status: 'APPROVED', siteTimezone: { not: null } },
      select: { siteLocation: true, siteTimezone: true },
    });
    if (row && isValidTimeZone(row.siteTimezone)) return { zone: row.siteTimezone, place: row.siteLocation || null };
  } catch { /* skip */ }
  return null;
}

/**
 * { zone, source, place, preference, profileZone } for the signed-in person.
 *   source 'preference' — they picked `zone`;
 *   source 'trip'       — Automatic, from an approved Vacation Pulse booking at `place`;
 *   source 'profile'    — Automatic, their technician zone (the page may still
 *                         prefer the browser when it is the Vancouver default);
 *   source 'browser'    — Automatic, nothing on the server: the page uses the browser.
 */
export async function resolveViewerTimeZone({
  prisma, email, technicianId = null, technicianZone = null, now = new Date(), includeAutomatic = false,
} = {}) {
  const profileZone = isValidTimeZone(technicianZone) ? technicianZone : null;
  const preference = await readTimeZonePreference(prisma, email);
  const chosen = preference && preference !== TIME_ZONE_AUTO ? preference : null;
  // `automatic` (the picker's "Automatic — now …" line) is only worked out when
  // asked for, or when it is the answer: /tickets/meta skips the trip lookup
  // for someone who picked a zone.
  let automatic = null;
  if (!chosen || includeAutomatic) {
    const trip = email ? await findTrip(prisma, { email, technicianId, todayKey: dayKeyIn(profileZone || PACIFIC, now) }) : null;
    if (trip) automatic = { zone: trip.zone, source: 'trip', place: trip.place };
    else if (profileZone) automatic = { zone: profileZone, source: 'profile', place: null };
    else automatic = { zone: null, source: 'browser', place: null };
  }
  const extra = includeAutomatic ? { automatic } : {};
  if (chosen) return { zone: chosen, source: 'preference', place: null, preference: chosen, profileZone, ...extra };
  return { ...automatic, preference: TIME_ZONE_AUTO, profileZone, ...extra };
}

export default { resolveViewerTimeZone, readTimeZonePreference, pickTripZone, zoneOfBookingPlace, isValidTimeZonePreference, TIME_ZONE_PREF_KEY };
