// Ticket header dates (5 Nov 2026, QA 11-05 #7): Pacific time, written the
// way people say it — "Tue 20 Oct, 9:14 AM" — with the year only when it is
// not this year, and relative words only where they add something.

export const PACIFIC = 'America/Vancouver';

function parts(date, opts, zone = PACIFIC) {
  const out = {};
  for (const p of new Intl.DateTimeFormat('en-US', { timeZone: zone, ...opts }).formatToParts(date)) out[p.type] = p.value;
  return out;
}

/** True when `zone` is an IANA time zone this browser knows. */
export function isValidTimeZone(zone) {
  if (!zone || typeof zone !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(0);
    return true;
  } catch {
    return false;
  }
}

/** The browser's own zone, or null when it cannot say. */
export function browserTimeZone() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(zone) ? zone : null;
  } catch {
    return null;
  }
}

// ── One time-zone rule for the ticket page (QA 12-14 #2, review round 1) ──
// Every absolute time on a ticket reads in the VIEWER's zone; the zone's short
// name is added only when it is not the workspace's, and the tooltip always
// gives the workspace's own reading, named by its city ("9:36 AM in Vancouver").

/**
 * The zone to show the viewer times in: their technician time zone; but
 * 'America/Vancouver' is also the column's default (often just never set), so
 * when it is that and the browser says otherwise, the browser wins. No (valid)
 * technician zone: the browser's; else Pacific.
 */
export function viewerTimeZone(profileZone, browser = browserTimeZone()) {
  const fromBrowser = isValidTimeZone(browser) ? browser : null;
  if (isValidTimeZone(profileZone)) {
    if (profileZone === PACIFIC && fromBrowser && !sameRegionAsPacific(fromBrowser)) return fromBrowser;
    return profileZone;
  }
  return fromBrowser || PACIFIC;
}

/**
 * QA 12-17 #1 review: a browser that reports America/Los_Angeles beside a
 * Vancouver profile is a BC computer, not a trip — and BC keeps UTC−7 all
 * year since Nov 2026 while Los Angeles is UTC−8 in winter, so it must not win.
 */
export function sameRegionAsPacific(zone) {
  return zone === PACIFIC || zone === 'America/Los_Angeles';
}

/** Two zones that read the same clock at this moment (Vancouver and Los Angeles) count as one. */
export function sameClock(zoneA, zoneB, at = new Date()) {
  if (zoneA === zoneB) return true;
  try {
    const fmt = (zone) => new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hour12: false }).format(at);
    return fmt(zoneA) === fmt(zoneB);
  } catch {
    return false;
  }
}

/** "Vancouver" from "America/Vancouver", "Port of Spain" from "America/Port_of_Spain". */
export function zoneCity(zone) {
  const last = String(zone || '').split('/').pop();
  return last ? last.replace(/_/g, ' ') : '';
}

// The North American abbreviations and the UTC offset (minutes) each one means.
const ABBREVIATION_OFFSETS = Object.freeze({
  PST: -480, PDT: -420, MST: -420, MDT: -360, CST: -360, CDT: -300, EST: -300, EDT: -240,
  AST: -240, ADT: -180, NST: -210, NDT: -150, AKST: -540, AKDT: -480, HST: -600,
});
// What each generic name may mean (standard and daylight offsets).
const GENERIC_OFFSETS = Object.freeze({
  PT: [-480, -420], MT: [-420, -360], CT: [-360, -300], ET: [-300, -240], AT: [-240, -180], NT: [-210, -150], AKT: [-540, -480], HT: [-600],
});

/** "GMT-7" / "GMT+5:30" / "GMT" → minutes east of UTC; null when unreadable. */
export function offsetMinutes(gmt) {
  const m = /^(?:GMT|UTC)(?:([+-])(\d{1,2})(?::?(\d{2}))?)?$/.exec(String(gmt || '').trim());
  if (!m) return null;
  if (!m[1]) return 0;
  const n = Number(m[2]) * 60 + Number(m[3] || 0);
  return m[1] === '-' ? -n : n;
}

/**
 * The short label for a zone from what Intl says about it:
 *  - the short generic name ("PT", "MT", "ET", "AT") when it is short and
 *    agrees with the real offset;
 *  - else the short name when it is an abbreviation that agrees, or a GMT
 *    offset ("GMT", "GMT+1", "GMT+5:30");
 *  - never a long name ("United Kingdom Time"), and never a name that says
 *    another offset: since BC's permanent UTC-7 (1 Nov 2026) older tz data
 *    can still call a Vancouver moment "PST"/"PT". Then "Vancouver time".
 */
export function labelFromParts({ short = '', generic = '', offset = '', city = '' } = {}) {
  const real = offsetMinutes(offset);
  const cityLabel = city ? `${city} time` : (offset || short || '');
  const abbr = String(short || '').trim();
  if (abbr && Object.prototype.hasOwnProperty.call(ABBREVIATION_OFFSETS, abbr) && real !== null && ABBREVIATION_OFFSETS[abbr] !== real) return cityLabel;
  const gen = String(generic || '').trim();
  if (gen && Object.prototype.hasOwnProperty.call(GENERIC_OFFSETS, gen)) {
    // The generic name must be the short name's own family ("MST" → "MT"): a
    // UTC-7 Vancouver called "MST" but "PT" reads as Pacific (UTC-8 in winter).
    const known = abbr && Object.prototype.hasOwnProperty.call(ABBREVIATION_OFFSETS, abbr);
    if (known && abbr.replace(/[SD]T$/, 'T') !== gen) return cityLabel;
    if (real === null || GENERIC_OFFSETS[gen].includes(real)) return gen;
    return cityLabel;
  }
  if (abbr && Object.prototype.hasOwnProperty.call(ABBREVIATION_OFFSETS, abbr)) return abbr;
  if (offsetMinutes(abbr) !== null) return abbr;
  if (offset && offsetMinutes(offset) !== null) return offset;
  return cityLabel;
}

/** The short label for `zone` at `at` (see labelFromParts). */
export function zoneAbbreviation(zone, at = new Date()) {
  const name = (style) => {
    try { return parts(at, { timeZoneName: style }, zone).timeZoneName || ''; } catch { return ''; }
  };
  return labelFromParts({ short: name('short'), generic: name('shortGeneric'), offset: name('shortOffset'), city: zoneCity(zone) });
}

/** "Tue 20 Oct, 9:14 AM" in `zone`; the year only when it is not this year (in that zone), or always with `year`. */
export function formatWhenIn(value, zone = PACIFIC, now = new Date(), { year = false } = {}) {
  const d = toDate(value);
  if (!d) return '—';
  const z = isValidTimeZone(zone) ? zone : PACIFIC;
  const p = parts(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }, z);
  const thisYear = parts(now, { year: 'numeric' }, z).year;
  return `${p.weekday} ${p.day} ${p.month}${year || p.year !== thisYear ? ` ${p.year}` : ''}, ${p.hour}:${p.minute} ${p.dayPeriod}`;
}

/** The other shapes the ticket page uses, in `zone`: "Oct 20, 9:14 AM", "Oct 20", "9:14 AM". */
function shapeIn(d, zone, style, now) {
  if (style === 'when') return formatWhenIn(d, zone, now);
  const p = parts(d, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }, zone);
  const thisYear = parts(now, { year: 'numeric' }, zone).year;
  const day = `${p.month} ${p.day}${p.year !== thisYear ? `, ${p.year}` : ''}`;
  const time = `${p.hour}:${p.minute} ${p.dayPeriod}`;
  if (style === 'day') return day;
  if (style === 'time') return time;
  return `${day}, ${time}`; // 'dayTime'
}

const STYLES = new Set(['when', 'dayTime', 'day', 'time']);

/**
 * THE helper for an absolute time on the ticket page. `zones` = { viewerZone,
 * workspaceZone }. `style`: 'when' ("Tue 20 Oct, 9:14 AM"), 'dayTime'
 * ("Oct 20, 9:14 AM"), 'day' ("Oct 20") or 'time' ("9:14 AM").
 * → { text, title, differs, zone }: `text` in the viewer's zone, with its short
 * label when that is not the workspace's clock (a date alone gets none);
 * `title` the workspace's reading with the year and its city
 * ("Wed 9 Dec 2026, 9:36 AM in Vancouver").
 */
export function zonedTime(value, { viewerZone, workspaceZone = PACIFIC, now = new Date() } = {}, style = 'when') {
  const shape = STYLES.has(style) ? style : 'when';
  const d = toDate(value);
  const work = isValidTimeZone(workspaceZone) ? workspaceZone : PACIFIC;
  const mine = isValidTimeZone(viewerZone) ? viewerZone : work;
  if (!d) return { text: '—', title: '', differs: false, zone: mine };
  const nowDate = toDate(now) || new Date();
  const differs = !sameClock(mine, work, d);
  const title = `${formatWhenIn(d, work, nowDate, { year: true })} in ${zoneCity(work)}`;
  const text = shapeIn(d, differs ? mine : work, shape, nowDate);
  return { text: differs && shape !== 'day' ? `${text} ${zoneAbbreviation(mine, d)}` : text, title, differs, zone: differs ? mine : work };
}

/** zonedTime in the header's shape (kept for the header and its tests). */
export function viewerWhen(value, zones = {}) {
  return zonedTime(value, zones, 'when');
}

/** Tooltip form in `zone`, always with the year and the zone: "Tue 20 Oct 2026, 9:14 AM PDT". */
export function formatFullIn(value, zone = PACIFIC) {
  const d = toDate(value);
  if (!d) return '';
  const z = isValidTimeZone(zone) ? zone : PACIFIC;
  const p = parts(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short' }, z);
  return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} ${p.dayPeriod} ${p.timeZoneName}`;
}

function toDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "Tue 20 Oct, 9:14 AM" (Pacific); "Tue 20 Oct 2025, 9:14 AM" in another year. */
export function formatPacificWhen(value, now = new Date()) {
  const d = toDate(value);
  if (!d) return '—';
  const p = parts(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
  const thisYear = parts(now, { year: 'numeric' }).year;
  return `${p.weekday} ${p.day} ${p.month}${p.year !== thisYear ? ` ${p.year}` : ''}, ${p.hour}:${p.minute} ${p.dayPeriod}`;
}

/** The day alone: "Tue 20 Oct" (Pacific); "Tue 20 Oct 2025" in another year. */
export function formatPacificDay(value, now = new Date()) {
  const d = toDate(value);
  if (!d) return '—';
  const p = parts(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const thisYear = parts(now, { year: 'numeric' }).year;
  return `${p.weekday} ${p.day} ${p.month}${p.year !== thisYear ? ` ${p.year}` : ''}`;
}

/** Board cards (QA 11-05b #2): "2 h ago" within the last day, else "Tue 20 Oct". */
export function dayOrAgo(value, now = Date.now()) {
  return isRecent(value, now) ? agoWords(value, now) : formatPacificDay(value, new Date(now));
}

/** Tooltip form, always with the year and the zone: "Tue 20 Oct 2026, 9:14 AM PDT". */
export function formatPacificFull(value) {
  const d = toDate(value);
  if (!d) return '';
  const p = parts(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short' });
  return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} ${p.dayPeriod} ${p.timeZoneName}`;
}

/** "just now", "5 min ago", "2 h ago", "16 days ago", "3 months ago", "2 years ago". */
export function agoWords(value, now = Date.now()) {
  const d = toDate(value);
  if (!d) return '';
  const seconds = Math.max(0, Math.round((now - d.getTime()) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 60) return days === 1 ? '1 day ago' : `${days} days ago`;
  const months = Math.floor(days / 30.4);
  if (months < 24) return `${months} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}

/** Within the last day: worth saying "2 h ago" instead of the date. */
export function isRecent(value, now = Date.now()) {
  const d = toDate(value);
  return Boolean(d) && now - d.getTime() < 24 * 3600 * 1000 && now >= d.getTime() - 60 * 1000;
}

/** whenOnce for the viewer (QA 12-14 #2): "2 h ago" when recent, else viewerWhen's text; with its tooltip. */
export function viewerWhenOnce(value, { viewerZone, workspaceZone = PACIFIC, now = Date.now() } = {}) {
  const at = viewerWhen(value, { viewerZone, workspaceZone, now: new Date(now) });
  return isRecent(value, now) ? { ...at, text: agoWords(value, now) } : at;
}

/** One reading of a moment: "2 h ago" when recent, else "Thu 22 Oct, 1:05 PM". */
export function whenOnce(value, now = Date.now()) {
  return isRecent(value, now) ? agoWords(value, now) : formatPacificWhen(value, new Date(now));
}
