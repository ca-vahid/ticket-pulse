// Tickets list date window (QA 10-16 #7): 7 days · 30 days · 90 days · All
// time, on the toolbar and in the rail's Created section (one state, so the
// two always agree). The backend reads it as ?createdWithin= and hides only
// FINISHED tickets created before the window: work still in progress always
// shows, however old (backend/src/utils/createdWindow.js).
//
// Where the window comes from, strongest first:
//  1. explicit Created dates in the URL (createdFrom/createdTo) — "Custom",
//     the window steps aside;
//  2. ?created=<key> in the URL — a one-off for this view ("Show all time");
//  3. the person's own default (queue.createdWindow preference), 90 days
//     until they pick another.
// The created_* cards carry their own dates, so they are not windowed. A
// typed search keeps the window (perf D2, 6 Dec 2026: an unwindowed search read
// all 98k IT tickets on every keystroke); "All time" widens it, and a typed
// ticket number is found whatever its age (the server lets exact refs past).

import { format } from 'date-fns';

export const WINDOW_CHOICES = [
  { key: '7d', short: '7d', label: '7 days', days: 7 },
  { key: '30d', short: '30d', label: '30 days', days: 30 },
  { key: '90d', short: '90d', label: '90 days', days: 90 },
  { key: 'all', short: 'All', label: 'All time', days: null },
];
export const DEFAULT_WINDOW = '90d';
export const WINDOW_PREF_KEY = 'queue.createdWindow';
export const WINDOW_STORAGE_KEY = 'tp_queue_created_window';

// QA 11-30: one plain sentence per window chip, shared by the toolbar and the
// rail, so nobody reads "7 days" as a strict created range (the calendar
// presets — "Last week", "This month" — are the strict ranges).
export const WINDOW_CAPTION = 'Show finished tickets from the last';
export function windowChipTitle(choice) {
  if (!choice) return '';
  if (choice.key === 'all') return 'Shows every ticket, whatever its age.';
  return `Hides finished tickets created more than ${choice.label} ago. Open and pending tickets always show.`;
}

/**
 * Tooltip for a calendar preset: its exact days, e.g. "Created Mon 23 Nov –
 * Sun 29 Nov". The year shows only when the range is not in this year.
 */
export function createdRangeTitle(from, to, now = new Date()) {
  const fmt = (d) => format(d, d.getFullYear() === now.getFullYear() ? 'EEE d MMM' : 'EEE d MMM yyyy');
  const a = fmt(from);
  const b = fmt(to);
  return a === b ? `Created ${a}` : `Created ${a} – ${b}`;
}

// Link-only windows (perf Phase 1): valid in ?created= but never offered as a
// choice. The header search's "View all" opens the list on its own scope —
// open work plus the last 12 months — so the list shows what the dropdown counted.
export const LINK_ONLY_WINDOWS = [
  { key: '365d', short: '12m', label: '12 months', days: 365 },
];
export const isWindowKey = (v) => WINDOW_CHOICES.some((c) => c.key === v) || LINK_ONLY_WINDOWS.some((c) => c.key === v);
export const windowChoice = (key) => WINDOW_CHOICES.find((c) => c.key === key) || LINK_ONLY_WINDOWS.find((c) => c.key === key) || null;
/** True for a window the controls do not offer (only a link can set it). */
export const isLinkOnlyWindow = (key) => LINK_ONLY_WINDOWS.some((c) => c.key === key);

/**
 * The window in force for the list.
 * Returns { key, custom, applied, statsKey, searching }:
 *  - key: '7d' | '30d' | '90d' | 'all' (what the control shows as picked)
 *  - custom: explicit Created dates are set (none of the choices is picked)
 *  - applied: the list request carries createdWithin=key
 *  - statsKey: the window the stat cards are counted in (null = all time) —
 *    a card click keeps the window but drops dates and search, so cards
 *    always count in the token/default window
 *  - searching: a typed search is running (it stays inside the window, D2)
 */
export function resolveCreatedWindow({ token = '', pref = DEFAULT_WINDOW, createdFrom = '', createdTo = '', segment = '', q = '' } = {}) {
  const key = isWindowKey(token) ? token : (isWindowKey(pref) ? pref : DEFAULT_WINDOW);
  const custom = Boolean(createdFrom || createdTo);
  const searching = Boolean(String(q || '').trim());
  const ownDates = String(segment || '').startsWith('created_');
  const applied = key !== 'all' && !custom && !ownDates;
  return { key, custom, applied, statsKey: key === 'all' ? null : key, searching };
}

export function readStoredWindow() {
  try {
    const v = localStorage.getItem(WINDOW_STORAGE_KEY);
    return isWindowKey(v) ? v : DEFAULT_WINDOW;
  } catch {
    return DEFAULT_WINDOW;
  }
}

export function storeWindow(key) {
  try { localStorage.setItem(WINDOW_STORAGE_KEY, key); } catch { /* private mode */ }
}
