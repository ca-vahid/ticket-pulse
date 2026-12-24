import { useEffect, useState } from 'react';
import { OFF_SWITCH_FROM, actAt, msToNextChange } from './acts';

/**
 * Which holiday act is on, stamped as <html data-holiday="...">. index.html
 * stamps it before first paint; this keeps it right while a tab stays open, so
 * the page moves to the next act (and back to normal) without a reload.
 *
 * Nobody's saved theme changes: ThemeContext only shows light while an act is on.
 */
export const HOLIDAY_EVENT = 'tp:holiday-changed';
export const HOLIDAY_CLOSED_EVENT = 'tp:holiday-closed';
const OFF_KEY = 'tp_holiday_off';
const PREVIEW_KEY = 'tp_holiday_preview';

const matches = (query) => {
  try { return window.matchMedia?.(query)?.matches === true; } catch { return false; }
};
const read = (store, key) => { try { return store().getItem(key); } catch { return null; } };

/** ?holiday=eve shows one act in this tab only; ?holiday=clear ends that. */
function previewAct() {
  try {
    const asked = new URLSearchParams(window.location.search).get('holiday');
    if (asked === 'clear') sessionStorage.removeItem(PREVIEW_KEY);
    else if (asked && /^(christmas|boxing|between|eve|newyear)$/.test(asked)) sessionStorage.setItem(PREVIEW_KEY, asked);
  } catch { /* storage blocked */ }
  return read(() => sessionStorage, PREVIEW_KEY);
}

export const holidayTurnedOff = () => read(() => localStorage, OFF_KEY) === 'true';

export function currentAct(now = Date.now()) {
  if (typeof window === 'undefined') return null;
  // Tests render the everyday app; a test that wants an act stamps it itself.
  if (import.meta.env?.MODE === 'test' && !window.__tpHolidayTest) return null;
  if (matches('(prefers-contrast: more)') || matches('(forced-colors: active)')) return null;
  const preview = previewAct();
  if (preview) return preview;
  if (holidayTurnedOff() && now >= OFF_SWITCH_FROM) return null;
  return actAt(now);
}

export function stampedAct() {
  return typeof document === 'undefined' ? null : document.documentElement.dataset.holiday || null;
}

export function applyHoliday() {
  const root = document.documentElement;
  const before = stampedAct();
  const act = currentAct();
  if (act) root.dataset.holiday = act; else delete root.dataset.holiday;
  const icon = document.querySelector('link[rel="icon"][sizes="32x32"]');
  if (icon) icon.setAttribute('href', act === 'christmas' ? '/brand/holiday/favicon-hat.png' : '/brand/favicon-32.png');
  if (before !== act) window.dispatchEvent(new CustomEvent(HOLIDAY_EVENT, { detail: { act, before } }));
  return act;
}

export function setHolidayOff(off) {
  try {
    if (off) localStorage.setItem(OFF_KEY, 'true'); else localStorage.removeItem(OFF_KEY);
  } catch { /* private mode */ }
  applyHoliday();
}

export function installHoliday() {
  applyHoliday();
  let timer = null;
  const arm = () => {
    clearTimeout(timer);
    const wait = msToNextChange();
    if (wait === null) return;
    // Re-check at least hourly: a sleeping laptop holds timers back.
    timer = setTimeout(() => { applyHoliday(); arm(); }, Math.min(wait + 50, 3600e3));
  };
  arm();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { applyHoliday(); arm(); } });
  window.addEventListener('storage', (e) => { if (e.key === OFF_KEY) applyHoliday(); });
}

/** The act on screen ('christmas' … 'newyear'), or null on an ordinary day. */
export function useHoliday() {
  const [act, setAct] = useState(stampedAct);
  useEffect(() => {
    const onChange = () => setAct(stampedAct());
    onChange();
    window.addEventListener(HOLIDAY_EVENT, onChange);
    return () => window.removeEventListener(HOLIDAY_EVENT, onChange);
  }, []);
  return act;
}

/** Classes for the dressed-up dark frame (rail, top bar, ticket banner). */
export const useHolidayFrame = () => (useHoliday() ? 'dark tp-holiday-frame' : '');

/** A ticket was closed or resolved here: play this act's moment. */
export function celebrateClosed(status) {
  if (!stampedAct() || !/^(resolved|closed)/i.test(String(status || ''))) return;
  window.dispatchEvent(new CustomEvent(HOLIDAY_CLOSED_EVENT));
}
