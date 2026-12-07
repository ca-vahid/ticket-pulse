import { formatInTimeZone } from 'date-fns-tz';

/**
 * Fast local calendar parts for bucketing many timestamps into days, weeks,
 * months and hours of a time zone (Analytics performance work, Dec 2026).
 *
 * formatInTimeZone per row cost tens of microseconds each; a 12-month
 * Analytics compute called it 3-4 times for each of tens of thousands of rows
 * and held the event loop for seconds. Every time-zone offset in the tz
 * database is a multiple of 15 minutes and changes on a 15-minute boundary of
 * UTC, so all instants inside one 15-minute UTC slot share the same local
 * date, hour and weekday. We format each slot once with one cached
 * Intl.DateTimeFormat per zone (same ICU data as date-fns-tz, so the same
 * answers — including BC's permanent UTC-7 from Nov 2026) and reuse it.
 *
 * The zone comes from the request's query string, so the caches are bounded:
 * at most MAX_ZONES zones (least recently used zone evicted first) and
 * MAX_TOTAL_SLOTS slot entries across all zones (oldest zones evicted until
 * the total fits; a single zone over the cap starts over).
 */

const SLOT_MS = 15 * 60 * 1000;
export const MAX_ZONES = 8;
export const MAX_TOTAL_SLOTS = 200_000; // ~5.7 years of slots for one zone
// zone -> { dtf, slots: Map<slot, parts> }, Map order = least recently used first
const zones = new Map();
let totalSlots = 0;
let lastZone = null;
let lastEntry = null;

function evictZone(zone) {
  const entry = zones.get(zone);
  if (!entry) return;
  totalSlots -= entry.slots.size;
  zones.delete(zone);
  if (lastZone === zone) { lastZone = null; lastEntry = null; }
}

function zoneEntry(timeZone) {
  if (timeZone === lastZone && lastEntry) return lastEntry;
  let entry = zones.get(timeZone);
  if (entry) {
    // Mark most recently used.
    zones.delete(timeZone);
    zones.set(timeZone, entry);
  } else {
    // Throws RangeError for an unknown zone before anything is cached.
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      weekday: 'short',
    });
    entry = { dtf, slots: new Map() };
    zones.set(timeZone, entry);
    while (zones.size > MAX_ZONES) evictZone(zones.keys().next().value);
  }
  lastZone = timeZone;
  lastEntry = entry;
  return entry;
}

function computeParts(dtf, slotStartMs) {
  const out = {};
  for (const part of dtf.formatToParts(new Date(slotStartMs))) {
    if (part.type !== 'literal') out[part.type] = part.value;
  }
  const hour = out.hour === '24' ? '00' : out.hour;
  return {
    dayKey: `${out.year}-${out.month}-${out.day}`,
    monthKey: `${out.year}-${out.month}`,
    hour,
    weekday: out.weekday,
  };
}

/**
 * { dayKey 'yyyy-MM-dd', monthKey 'yyyy-MM', hour 'HH', weekday 'Mon' } of
 * `date` in `timeZone`. Invalid dates fall through to formatInTimeZone so
 * they fail exactly as before (RangeError).
 */
export function localDateParts(date, timeZone) {
  const ms = date instanceof Date ? date.getTime() : new Date(date).getTime();
  if (!Number.isFinite(ms)) {
    const dayKey = formatInTimeZone(date, timeZone, 'yyyy-MM-dd');
    return { dayKey, monthKey: dayKey.slice(0, 7), hour: formatInTimeZone(date, timeZone, 'HH'), weekday: formatInTimeZone(date, timeZone, 'EEE') };
  }
  const slot = Math.floor(ms / SLOT_MS);
  const entry = zoneEntry(timeZone);
  let parts = entry.slots.get(slot);
  if (!parts) {
    parts = computeParts(entry.dtf, slot * SLOT_MS);
    if (totalSlots >= MAX_TOTAL_SLOTS) {
      // Evict least recently used OTHER zones first; if this zone alone is
      // the problem, it starts over.
      for (const zone of [...zones.keys()]) {
        if (totalSlots < MAX_TOTAL_SLOTS) break;
        if (zone !== timeZone) evictZone(zone);
      }
      if (totalSlots >= MAX_TOTAL_SLOTS) {
        totalSlots -= entry.slots.size;
        entry.slots.clear();
      }
    }
    entry.slots.set(slot, parts);
    totalSlots += 1;
  }
  return parts;
}

export function localDayKey(date, timeZone) {
  return localDateParts(date, timeZone).dayKey;
}

/** Test hooks. */
export function _tzDatePartsCacheStats() {
  return { zones: zones.size, totalSlots, zoneNames: [...zones.keys()] };
}
export function _resetTzDatePartsCache() {
  zones.clear();
  totalSlots = 0;
  lastZone = null;
  lastEntry = null;
}
