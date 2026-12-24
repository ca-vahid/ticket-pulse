import { flushUnsavedWork, hasUnsavedWork } from './unsavedWork';

/**
 * A tab left open picks up a new release by itself (23 Dec 2026), at a moment
 * nobody would notice. lazyRoute.jsx covers the tab that has already hit a
 * missing chunk; this covers the one that keeps running the old screens.
 *
 * It reloads only when ALL of these hold:
 *  - the tab was in the background for 10 minutes, or untouched for 30;
 *  - it shows a page people read (READING_PAGES), whose state is in the URL;
 *  - nothing was typed, pasted, picked or changed since that page opened,
 *    hasUnsavedWork() finds no draft or dirty editor, and no dialog, menu or
 *    full-screen overlay is open (a choice made by clicking alone, such as a
 *    laptop in Request approval, leaves no other trace);
 *  - the published page names a different build AND that build's file is up;
 *  - this tab has not refreshed itself in the last 4 hours, nor ever for that
 *    build. No sessionStorage, no refresh: it can never loop.
 */
export const HIDDEN_MS = 10 * 60 * 1000;
export const IDLE_MS = 30 * 60 * 1000;
export const MIN_GAP_MS = 4 * 60 * 60 * 1000;
export const REFRESH_KEY = 'tp_release_refresh';
const TICK_MS = 5 * 60 * 1000;
const READING_PAGES = /^\/(dashboard|timeline|analytics|approvals|tickets|tickets\/\d+|technician\/\d+)\/?$/;
const ENTRY_RE = /\/assets\/index-[\w-]+\.js/;

const runningEntry = () => {
  const src = document.querySelector('script[type="module"][src*="/assets/index-"]')?.getAttribute('src');
  return src?.match(ENTRY_RE)?.[0] || null; // null under the dev server
};

// Not every pop-up carries a dialog role, so overlays count by their classes too.
const OPEN_LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], dialog[open], .fixed.inset-0';
const busyPage = () => Boolean(document.querySelector(OPEN_LAYER)) || hasUnsavedWork();

/** The build the site is publishing now, or null when it is not fully up. */
async function publishedEntry(fetchFn) {
  const page = await fetchFn('/', { cache: 'no-store', credentials: 'omit' });
  if (!page.ok) return null;
  const entry = (await page.text()).match(ENTRY_RE)?.[0];
  if (!entry) return null;
  const file = await fetchFn(entry, { method: 'HEAD', cache: 'no-store', credentials: 'omit' });
  return file.ok && /javascript/.test(file.headers.get('content-type') || '') ? entry : null;
}

export function installReleaseRefresh({ reload = () => window.location.reload(), fetchFn = (...a) => window.fetch(...a) } = {}) {
  const running = runningEntry();
  if (!running) return () => {};
  let lastTouched = Date.now();
  let editedOn = null; // the path where something was typed or changed
  let checking = false;

  const readLast = () => JSON.parse(window.sessionStorage.getItem(REFRESH_KEY) || '{}');
  const quiet = () => {
    const wait = document.hidden ? HIDDEN_MS : IDLE_MS;
    return Date.now() - lastTouched >= wait
      && READING_PAGES.test(window.location.pathname)
      && editedOn !== window.location.pathname
      && navigator.onLine !== false
      && !busyPage();
  };
  const check = async ({ returning = false } = {}) => {
    if (checking) return;
    // Coming back after a long absence counts as quiet: like opening it afresh.
    const touchedAt = lastTouched;
    const stillQuiet = () => (returning ? lastTouched === touchedAt && READING_PAGES.test(window.location.pathname) && editedOn !== window.location.pathname && navigator.onLine !== false && !busyPage() : quiet());
    if (!stillQuiet()) return;
    checking = true;
    try {
      const last = readLast();
      if (last.at && Date.now() - last.at < MIN_GAP_MS) return;
      const entry = await publishedEntry(fetchFn);
      if (!entry || entry === running || entry === last.entry) return;
      if (!stillQuiet()) return; // they came back while we looked
      window.sessionStorage.setItem(REFRESH_KEY, JSON.stringify({ at: Date.now(), entry }));
      flushUnsavedWork();
      reload();
    } catch { /* offline, blocked storage: try again later */ } finally { checking = false; }
  };

  const onTouch = () => { lastTouched = Date.now(); };
  const onEdit = () => { editedOn = window.location.pathname; onTouch(); };
  const onVisibility = () => {
    if (document.hidden) { onTouch(); return; }
    if (Date.now() - lastTouched >= HIDDEN_MS) check({ returning: true }); else onTouch();
  };
  const touches = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
  touches.forEach((t) => window.addEventListener(t, onTouch, { capture: true, passive: true }));
  ['input', 'change', 'drop', 'paste'].forEach((t) => window.addEventListener(t, onEdit, true));
  document.addEventListener('visibilitychange', onVisibility);
  const timer = setInterval(() => check(), TICK_MS);
  return () => {
    clearInterval(timer);
    touches.forEach((t) => window.removeEventListener(t, onTouch, { capture: true }));
    ['input', 'change', 'drop', 'paste'].forEach((t) => window.removeEventListener(t, onEdit, true));
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
