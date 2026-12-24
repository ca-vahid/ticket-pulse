/**
 * Holiday look, 23 Dec 2026 to 5 Jan 2027: one forced theme that changes with
 * the calendar. This file is the calendar; index.html carries a copy of the
 * dates for its pre-paint script (acts.test.js keeps the two in step).
 *
 * Each act covers days people are logged in, so Boxing Day also greets Monday
 * and New Year's Day also greets the first Monday back. BC stays on UTC-7 all
 * year since 1 Nov 2026: 07:00Z is midnight Pacific.
 *
 * To end it early: set HOLIDAY_ENABLED to false here AND `on = false` in
 * index.html, then release the frontend.
 */
export const HOLIDAY_ENABLED = true;

export const ACTS = Object.freeze([
  { id: 'christmas', from: '2026-12-23T07:00:00Z', to: '2026-12-26T07:00:00Z' },
  { id: 'boxing', from: '2026-12-26T07:00:00Z', to: '2026-12-29T07:00:00Z' },
  { id: 'between', from: '2026-12-29T07:00:00Z', to: '2026-12-30T07:00:00Z' },
  { id: 'eve', from: '2026-12-30T07:00:00Z', to: '2027-01-01T07:00:00Z' },
  { id: 'newyear', from: '2027-01-01T07:00:00Z', to: '2027-01-05T13:00:00Z' },
]);

export const CHRISTMAS_AT = Date.parse('2026-12-25T07:00:00Z');
export const NEW_YEAR_AT = Date.parse('2027-01-01T07:00:00Z');
/** The menu's off switch appears once people are back at work. */
export const OFF_SWITCH_FROM = Date.parse('2026-12-28T07:00:00Z');
/** The team count starts here (a calendar day in the workspace's time zone). */
export const COUNT_FROM_DAY = '2026-12-23';

export function actAt(now = Date.now()) {
  if (!HOLIDAY_ENABLED) return null;
  return ACTS.find((a) => now >= Date.parse(a.from) && now < Date.parse(a.to))?.id || null;
}

/** ms until the act next changes, or null when nothing is left. */
export function msToNextChange(now = Date.now()) {
  const next = ACTS.flatMap((a) => [Date.parse(a.from), Date.parse(a.to)]).filter((t) => t > now);
  return next.length ? Math.min(...next) - now : null;
}

// Pacific calendar day and weekday without the browser's time-zone data, which
// may still have the old winter clock.
const pacific = (now) => new Date(now - 7 * 3600e3);
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function countdownText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n) => String(n).padStart(2, '0');
  const days = Math.floor(s / 86400);
  const clock = `${two(Math.floor(s / 3600) % 24)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
  return days ? `${days}d ${clock}` : clock;
}

/** { title, line, countdown } for the banner and the top bar. */
export function greetingFor(act, now = Date.now()) {
  const day = pacific(now);
  const date = day.getUTCDate();
  const weekday = WEEKDAYS[day.getUTCDay()];
  switch (act) {
  case 'christmas':
    if (date >= 25) return { title: 'Merry Christmas', line: 'If you are reading this today, go back to the couch.' };
    if (date === 24) return { title: 'It’s Christmas Eve', line: 'Close what you can. The rest will keep.', countdown: { to: CHRISTMAS_AT, label: 'to Christmas' } };
    return { title: 'Almost Christmas', line: 'The rig is lit and the sleigh is loaded.', countdown: { to: CHRISTMAS_AT, label: 'to Christmas' } };
  case 'boxing':
    return weekday === 'Monday'
      ? { title: 'Welcome back', line: 'Mind the wrapping paper.' }
      : { title: 'Happy Boxing Day', line: 'Everything is open except us.' };
  case 'between':
    return { title: `It’s ${weekday}. Probably.`, line: 'Nobody will check.' };
  case 'eve':
    return { title: 'Last tickets of 2026', line: 'Leave them behind if you can.', countdown: { to: NEW_YEAR_AT, label: 'to 2027' } };
  case 'newyear':
    return date === 1
      ? { title: 'Happy 2027', line: 'A clean queue is a fine resolution.' }
      : { title: 'Happy 2027', line: 'It’s fine to write 2026 for another week.' };
  default:
    return null;
  }
}

export const EMPTY_LINES = Object.freeze({
  christmas: 'All wrapped up. Go have some eggnog.',
  boxing: 'Every box is open. Nothing left inside.',
  between: 'Nothing here. Nobody is sure what day it is anyway.',
  eve: 'Nothing left for 2026. Find the champagne.',
  newyear: 'A clean slate, exactly as promised.',
});
