/**
 * The time zone a person reads ticket times in (QA 12-17 #1: "the time zone
 * should follow the agent when they travel").
 *
 * Order:
 *   1. their own choice ("Time zone" in the account menu): a zone they picked
 *      — `ui.timeZone` in user_preferences, the newest row across workspaces,
 *      so it follows them from one workspace to another;
 *   2. Automatic (the default): an approved, full-day Vacation Pulse booking
 *      that covers today and names a place — the office of a site visit (its
 *      time zone), or a "where" text naming a known city, its province / state
 *      / country respected ("London, Ontario") — "your trip to Halifax";
 *      a booking with no usable place, or for part of a day, is skipped;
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
  const zone = zoneOfPlaceText(where);
  return zone ? { zone, place: where } : null;
}

const normText = (v) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[.]/g, '').replace(/\s+/g, ' ').trim();
const CA_PROVINCES = new Set([
  'british columbia', 'bc', 'alberta', 'ab', 'saskatchewan', 'sk', 'manitoba', 'mb', 'ontario', 'on', 'quebec', 'qc',
  'new brunswick', 'nb', 'nova scotia', 'ns', 'prince edward island', 'pe', 'pei', 'newfoundland and labrador', 'newfoundland', 'nl',
  'yukon', 'yt', 'northwest territories', 'nt',
]);
/** Countries spanning several zones (the single-zone ones come from the requester table). */
const MULTI_ZONE_COUNTRIES = new Map([
  ['canada', 'canada'], ['usa', 'united states'], ['us', 'united states'], ['united states', 'united states'],
  ['united states of america', 'united states'], ['america', 'united states'], ['australia', 'australia'], ['au', 'australia'],
]);
/** The zone family a country's zones live in, to catch a city name from elsewhere ("Perth, Ontario"). */
const COUNTRY_ZONE_PREFIX = {
  canada: 'America/', 'united states': 'America/', australia: 'Australia/', chile: 'America/',
  'united kingdom': 'Europe/', uk: 'Europe/', england: 'Europe/', scotland: 'Europe/', ireland: 'Europe/',
};

/**
 * The zone of a free "where" text, or null. A qualifier after a comma is
 * respected: "London, Ontario" is Toronto, "Perth, Australia" is Perth,
 * "Portland, Maine" is New York. Without one, a known city named anywhere in
 * the text ("Client site, Calgary").
 */
export function zoneOfPlaceText(text) {
  const where = String(text || '').trim();
  if (!where) return null;
  const valid = (hit) => (hit && isValidTimeZone(hit.timezone) && hit.source !== 'freshservice_default' ? hit.timezone : null);
  const parts = where.split(',').map((s) => s.trim()).filter(Boolean);
  const isCity = (part) => resolveRequesterTimezone({ entraCity: part })?.source === 'entra_city';
  const cityAt = parts.findIndex(isCity);
  // Qualifiers: the parts after the city (or after the first part when no city is named).
  const quals = parts.slice(cityAt >= 0 ? cityAt + 1 : 1);
  let state = null;
  let country = null;
  for (const q of quals) {
    const n = normText(q);
    if (!state && CA_PROVINCES.has(n)) { state = q; country = country || 'canada'; continue; }
    if (!state && resolveRequesterTimezone({ entraState: q, entraCountry: 'united states' })?.source === 'entra_state') { state = q; country = country || 'united states'; continue; }
    if (MULTI_ZONE_COUNTRIES.has(n) || resolveRequesterTimezone({ entraCountry: q })?.source === 'entra_country') {
      if (!country) country = MULTI_ZONE_COUNTRIES.get(n) || q;
      continue;
    }
    // A qualifier we cannot read ("Springfield, Narnia"): skip the trip rather than guess.
    return null;
  }
  if (cityAt < 0 && !(state || country)) {
    // No city part and no qualifier: a known city named anywhere ("Client site Calgary").
    return valid(resolveRequesterTimezone({ entraCity: where, entraOfficeLocation: where }));
  }
  if (!(state || country)) return valid(resolveRequesterTimezone({ entraCity: parts[cityAt] }));
  const countryKey = normText(country);
  const fits = (zone) => {
    if (!zone) return false;
    // Canadian city zones only for a Canadian qualifier, US ones only for a US one
    // ("Vancouver, WA" is Pacific US time, "Victoria, TX" Central).
    if (countryKey === 'canada') return CANADA_ZONES.has(zone);
    if (countryKey === 'united states') return US_ZONES.has(zone);
    if (CANADA_ZONES.has(zone)) return false;
    const prefix = COUNTRY_ZONE_PREFIX[countryKey] || null;
    return !prefix || zone.startsWith(prefix);
  };
  if (cityAt >= 0) {
    const city = valid(resolveRequesterTimezone({ entraCity: parts[cityAt], entraState: state, entraCountry: country }));
    if (fits(city)) return city;
  }
  // The city is unknown, or a namesake from elsewhere: the province's / state's / country's zone.
  const area = resolveRequesterTimezone({ entraState: state, entraCountry: country });
  return area && (area.source === 'entra_state' || area.source === 'entra_country') ? valid(area) : null;
}

const CANADA_ZONES = new Set([
  'America/Vancouver', 'America/Edmonton', 'America/Regina', 'America/Winnipeg', 'America/Toronto',
  'America/Halifax', 'America/Moncton', 'America/St_Johns', 'America/Whitehorse', 'America/Yellowknife',
]);
const US_ZONES = new Set([
  'America/Los_Angeles', 'America/Denver', 'America/Phoenix', 'America/Chicago', 'America/New_York',
  'America/Anchorage', 'Pacific/Honolulu',
]);

/**
 * Pure: the first approved booking covering `todayKey` whose place has a known
 * zone. `bookings` newest first. Ended, future, unapproved and place-less
 * bookings are skipped, and so are part-day bookings (am / pm / hours): the
 * simpler correct choice — a few hours at another office do not move the whole
 * day's clock (review round 1).
 */
export function pickTripZone(bookings, todayKey) {
  for (const b of Array.isArray(bookings) ? bookings : []) {
    if (String(b?.status || '').toLowerCase() !== 'approved') continue;
    if (b.dayPart && String(b.dayPart).toLowerCase() !== 'full') continue;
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
        // Vacation Pulse stores addresses lowercase: an equals uses the index.
        email: String(email).toLowerCase(),
        status: 'approved',
        startDate: { lte: today },
        endDate: { gte: today },
        dayPart: 'full',
        OR: [{ siteOfficeId: { not: null } }, { siteLocation: { not: null } }],
      },
      select: {
        status: true, startDate: true, endDate: true, dayPart: true, siteLocation: true,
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
      where: { technicianId, leaveDate: today, status: 'APPROVED', isFullDay: true, siteTimezone: { not: null } },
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
