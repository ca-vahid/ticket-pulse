import { useEffect, useState } from 'react';
import { PACIFIC, browserTimeZone, isValidTimeZone, sameRegionAsPacific, zoneCity } from './ticketDates';

/**
 * The time zone ticket times read in (QA 12-17 #1: "the time zone should follow
 * the agent when they travel").
 *
 * The server resolves the person's own choice and their Vacation Pulse trips
 * (GET /tickets/me/time-zone, and actor.viewerTime on /tickets/meta):
 *   { zone, source: 'preference' | 'trip' | 'profile' | 'browser', place, preference, profileZone }
 * The page adds what only the browser knows (ticketDates.viewerTimeZone's rule):
 * a profile zone that is the 'America/Vancouver' column default gives way to a
 * browser that says otherwise, and no profile at all means this computer's zone.
 */

export const TIME_ZONE_PREF_KEY = 'ui.timeZone';
export const TIME_ZONE_AUTO = 'auto';
const CHANGED_EVENT = 'tp:viewer-time-changed';

/**
 * { zone, source, place } to show times in. Sources: 'preference', 'trip',
 * 'profile', 'browser', 'default' (nothing known: Pacific).
 */
export function resolveViewerZone({ viewerTime = null, profileZone = null, browser = browserTimeZone() } = {}) {
  if (viewerTime && (viewerTime.source === 'preference' || viewerTime.source === 'trip') && isValidTimeZone(viewerTime.zone)) {
    return { zone: viewerTime.zone, source: viewerTime.source, place: viewerTime.place || null };
  }
  const profile = viewerTime && 'profileZone' in viewerTime ? viewerTime.profileZone : profileZone;
  const fromBrowser = isValidTimeZone(browser) ? browser : null;
  if (isValidTimeZone(profile)) {
    // A Los Angeles browser beside a Vancouver profile stays Vancouver (BC keeps UTC−7 all year).
    if (profile === PACIFIC && fromBrowser && !sameRegionAsPacific(fromBrowser)) return { zone: fromBrowser, source: 'browser', place: null };
    return { zone: profile, source: 'profile', place: null };
  }
  if (fromBrowser) return { zone: fromBrowser, source: 'browser', place: null };
  return { zone: PACIFIC, source: 'default', place: null };
}

/** Why this zone, in plain words ("from your Vacation Pulse trip to Halifax"). */
export function sourceWords(resolved) {
  switch (resolved?.source) {
  case 'preference': return 'set by you';
  case 'trip': return `from your Vacation Pulse trip to ${resolved.place || zoneCity(resolved.zone)}`;
  case 'profile': return 'your profile';
  case 'browser': return 'this computer';
  default: return 'the default';
  }
}

/** "UTC−8", "UTC+5:30", "UTC" for a zone right now. */
export function zoneOffsetLabel(zone, at = new Date()) {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
      .formatToParts(at).find((p) => p.type === 'timeZoneName')?.value || '';
    const m = part.match(/([+-])(\d{1,2})(?::(\d{2}))?/);
    // Some ICU builds say "GMT", others "GMT+00:00": a zero offset always reads "UTC".
    if (!m || (Number(m[2]) === 0 && (!m[3] || m[3] === '00'))) return 'UTC';
    const minutes = m[3] && m[3] !== '00' ? `:${m[3]}` : '';
    return `UTC${m[1] === '-' ? '−' : '+'}${Number(m[2])}${minutes}`;
  } catch {
    return '';
  }
}

/** "9:36 AM" now in a zone. */
export function zoneClock(zone, at = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(at);
  } catch {
    return '';
  }
}

/**
 * The picker's list: regions, each zone with the cities people know it by.
 * Any other IANA zone is still reachable through the search.
 */
export const ZONE_GROUPS = Object.freeze([
  {
    region: 'Canada',
    zones: [
      { zone: 'America/Vancouver', cities: 'Vancouver, Victoria, Kelowna' },
      { zone: 'America/Edmonton', cities: 'Edmonton, Calgary, Yellowknife' },
      { zone: 'America/Regina', cities: 'Regina, Saskatoon' },
      { zone: 'America/Winnipeg', cities: 'Winnipeg' },
      { zone: 'America/Toronto', cities: 'Toronto, Ottawa, Montréal' },
      { zone: 'America/Halifax', cities: 'Halifax, Charlottetown' },
      { zone: 'America/Moncton', cities: 'Moncton, Fredericton, Saint John' },
      { zone: 'America/St_Johns', cities: "St. John's" },
      { zone: 'America/Whitehorse', cities: 'Whitehorse' },
    ],
  },
  {
    region: 'United States',
    zones: [
      { zone: 'America/Los_Angeles', cities: 'Seattle, Portland, San Francisco, Los Angeles' },
      { zone: 'America/Denver', cities: 'Denver, Salt Lake City' },
      { zone: 'America/Phoenix', cities: 'Phoenix' },
      { zone: 'America/Chicago', cities: 'Chicago, Dallas, Houston, Nashville' },
      { zone: 'America/New_York', cities: 'New York, Boston, Washington DC, Atlanta' },
      { zone: 'America/Anchorage', cities: 'Anchorage' },
      { zone: 'Pacific/Honolulu', cities: 'Honolulu' },
    ],
  },
  {
    region: 'Latin America & Caribbean',
    zones: [
      { zone: 'America/Santiago', cities: 'Santiago' },
      { zone: 'America/Santo_Domingo', cities: 'Santo Domingo' },
      { zone: 'America/Jamaica', cities: 'Kingston' },
      { zone: 'America/Puerto_Rico', cities: 'San Juan' },
      { zone: 'America/Mexico_City', cities: 'Mexico City' },
      { zone: 'America/Bogota', cities: 'Bogotá' },
      { zone: 'America/Lima', cities: 'Lima' },
      { zone: 'America/Sao_Paulo', cities: 'São Paulo' },
      { zone: 'America/Argentina/Buenos_Aires', cities: 'Buenos Aires' },
    ],
  },
  {
    region: 'Europe & Africa',
    zones: [
      { zone: 'Europe/London', cities: 'London, Edinburgh, Manchester' },
      { zone: 'Europe/Dublin', cities: 'Dublin' },
      { zone: 'Europe/Lisbon', cities: 'Lisbon' },
      { zone: 'Europe/Paris', cities: 'Paris, Brussels' },
      { zone: 'Europe/Amsterdam', cities: 'Amsterdam' },
      { zone: 'Europe/Berlin', cities: 'Berlin, Zürich, Vienna' },
      { zone: 'Europe/Madrid', cities: 'Madrid' },
      { zone: 'Africa/Johannesburg', cities: 'Johannesburg' },
    ],
  },
  {
    region: 'Asia & Pacific',
    zones: [
      { zone: 'Asia/Dubai', cities: 'Dubai' },
      { zone: 'Asia/Kolkata', cities: 'Mumbai, Delhi' },
      { zone: 'Asia/Singapore', cities: 'Singapore' },
      { zone: 'Asia/Manila', cities: 'Manila' },
      { zone: 'Asia/Hong_Kong', cities: 'Hong Kong' },
      { zone: 'Asia/Tokyo', cities: 'Tokyo' },
      { zone: 'Australia/Perth', cities: 'Perth' },
      { zone: 'Australia/Brisbane', cities: 'Brisbane' },
      { zone: 'Australia/Sydney', cities: 'Sydney, Canberra' },
      { zone: 'Australia/Melbourne', cities: 'Melbourne' },
      { zone: 'Australia/Adelaide', cities: 'Adelaide' },
      { zone: 'Pacific/Auckland', cities: 'Auckland, Wellington' },
    ],
  },
  {
    region: 'Other',
    zones: [{ zone: 'UTC', cities: 'Coordinated Universal Time' }],
  },
]);

const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function allZones() {
  try {
    return typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  } catch {
    return [];
  }
}

/**
 * The list filtered by a search ("syd", "halifax", "Europe/"): the regions
 * with their matching zones, then any other IANA zone that matches.
 */
export function searchZones(query) {
  const q = fold(query).trim();
  const curated = new Set(ZONE_GROUPS.flatMap((g) => g.zones.map((z) => z.zone)));
  if (!q) return ZONE_GROUPS.map((g) => ({ region: g.region, zones: [...g.zones] }));
  const hit = (z) => fold(`${z.zone} ${z.zone.replace(/_/g, ' ')} ${z.cities} ${zoneCity(z.zone)}`).includes(q);
  const groups = ZONE_GROUPS
    .map((g) => ({ region: g.region, zones: g.zones.filter(hit) }))
    .filter((g) => g.zones.length > 0);
  const more = allZones()
    .filter((zone) => !curated.has(zone))
    .map((zone) => ({ zone, cities: zoneCity(zone) }))
    .filter(hit)
    .slice(0, 40);
  if (more.length) groups.push({ region: 'More zones', zones: more });
  return groups;
}

// ── the latest server answer, shared by the account menu and the ticket pages ──
// Kept for an hour at most (review round 1): a trip ends, so an open page asks
// the server again every hour instead of holding the trip's zone forever.
export const VIEWER_TIME_TTL_MS = 60 * 60 * 1000;
let latest = null; // { value, at }

const freshLatest = (now = Date.now()) => (latest && now - latest.at < VIEWER_TIME_TTL_MS ? latest.value : null);

/** A newer server answer (the picker saved, or the hourly refresh): every ticket screen switches to it now. */
export function publishViewerTime(viewerTime, now = Date.now()) {
  latest = viewerTime ? { value: viewerTime, at: now } : null;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: latest?.value || null }));
}

// One shared hourly refresh for every mounted screen (review round 2): a single
// module-level timer while anything listens, and one request in flight at most.
let refreshTimer = null;
let listeners = 0;
let inFlight = null;

/** Ask the server again when the shared answer is over an hour old. */
export function refreshViewerTime() {
  if (freshLatest() || inFlight) return inFlight || Promise.resolve();
  inFlight = (async () => {
    try {
      const { ticketsAPI } = await import('../services/api');
      const res = await ticketsAPI.myTimeZone();
      if (res?.data) publishViewerTime(res.data);
    } catch { /* keep what the pages have */ } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

function startSharedRefresh() {
  listeners += 1;
  if (refreshTimer === null && typeof window !== 'undefined') {
    refreshTimer = window.setInterval(refreshViewerTime, VIEWER_TIME_TTL_MS);
  }
}

function stopSharedRefresh() {
  listeners = Math.max(0, listeners - 1);
  if (listeners === 0 && refreshTimer !== null) {
    window.clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

/**
 * actor.viewerTime from /tickets/meta, replaced by a newer answer (the picker,
 * or the shared hourly refresh while a page stays open).
 */
export function useViewerTime(fromMeta = null) {
  const [picked, setPicked] = useState(() => freshLatest());
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onChange = (e) => setPicked(e.detail || null);
    window.addEventListener(CHANGED_EVENT, onChange);
    startSharedRefresh();
    return () => {
      window.removeEventListener(CHANGED_EVENT, onChange);
      stopSharedRefresh();
    };
  }, []);
  return picked || fromMeta || null;
}

/** Tests only. */
export function _resetViewerTimeForTests() { latest = null; inFlight = null; }
/** Tests only: how many shared timers / listeners exist. */
export function _sharedRefreshStateForTests() { return { timer: refreshTimer !== null, listeners }; }
