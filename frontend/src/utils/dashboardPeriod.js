/**
 * The day, week or month last looked at on the dashboard. It survives a
 * refresh, but only until the end of that day: the next morning the dashboard
 * opens on now, not on a week somebody browsed to a month ago.
 */
const SAVED_ON = 'dashboardPeriodSavedOn';

export function readPeriod(key, now = new Date()) {
  try {
    if (localStorage.getItem(SAVED_ON) !== now.toDateString()) return null;
    const date = new Date(localStorage.getItem(key) || NaN);
    return Number.isNaN(date.getTime()) ? null : date;
  } catch {
    return null;
  }
}

export function savePeriod(key, date, now = new Date()) {
  try {
    localStorage.setItem(key, date.toISOString());
    localStorage.setItem(SAVED_ON, now.toDateString());
  } catch { /* private mode: it just starts on now next time */ }
}
