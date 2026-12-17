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

/**
 * The zone to show the viewer times in (QA 12-14 #2): their technician time
 * zone when they have a valid one, else the browser's, else Pacific.
 */
export function viewerTimeZone(profileZone) {
  if (isValidTimeZone(profileZone)) return profileZone;
  return browserTimeZone() || PACIFIC;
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

/** "PT", "MT", "ET", "AT" (generic, no daylight letter); the short name where the generic one is not known. */
export function zoneAbbreviation(zone, at = new Date()) {
  for (const timeZoneName of ['shortGeneric', 'short']) {
    try {
      const name = parts(at, { timeZoneName }, zone).timeZoneName;
      if (name) return name;
    } catch { /* this engine has no such name style */ }
  }
  return zone;
}

/** "Vancouver" from "America/Vancouver", "Port of Spain" from "America/Port_of_Spain". */
export function zoneCity(zone) {
  const last = String(zone || '').split('/').pop();
  return last ? last.replace(/_/g, ' ') : '';
}

/** "Tue 20 Oct, 9:14 AM" in `zone`; the year only when it is not this year (in that zone). */
export function formatWhenIn(value, zone = PACIFIC, now = new Date()) {
  const d = toDate(value);
  if (!d) return '—';
  const z = isValidTimeZone(zone) ? zone : PACIFIC;
  const p = parts(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }, z);
  const thisYear = parts(now, { year: 'numeric' }, z).year;
  return `${p.weekday} ${p.day} ${p.month}${p.year !== thisYear ? ` ${p.year}` : ''}, ${p.hour}:${p.minute} ${p.dayPeriod}`;
}

/**
 * A ticket-header moment for the person looking at it (QA 12-14 #2).
 * `text` is in the viewer's zone, with the zone's short name added when it is
 * not the workspace's ("Wed 9 Dec, 10:36 AM MT"). `title` is the workspace
 * reading: "Wed 9 Dec, 9:36 AM PT in Vancouver" when the zones differ, else the
 * usual full form ("Wed 9 Dec 2026, 9:36 AM PST"). `differs` says which.
 */
export function viewerWhen(value, { viewerZone, workspaceZone = PACIFIC, now = new Date() } = {}) {
  const d = toDate(value);
  const work = isValidTimeZone(workspaceZone) ? workspaceZone : PACIFIC;
  const mine = isValidTimeZone(viewerZone) ? viewerZone : work;
  if (!d) return { text: '—', title: '', differs: false, zone: mine };
  const differs = !sameClock(mine, work, d);
  if (!differs) return { text: formatWhenIn(d, work, now), title: formatFullIn(d, work), differs, zone: work };
  return {
    text: `${formatWhenIn(d, mine, now)} ${zoneAbbreviation(mine, d)}`,
    title: `${formatWhenIn(d, work, now)} ${zoneAbbreviation(work, d)} in ${zoneCity(work)}`,
    differs,
    zone: mine,
  };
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
