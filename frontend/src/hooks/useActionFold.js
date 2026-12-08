import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * The ticket header's action row folds instead of wrapping (Dec 2026).
 *
 * Levels, from roomy to tight:
 *   0  everything on the row: the buttons, the type / origin / mirror / AI
 *      chips and the queue pager;
 *   1  the chips leave the row for the created line (as quiet text);
 *   2+ buttons fold into More, one per level, in FOLD_ORDER (FOLD_ORDER_CLOSED
 *      on a resolved or closed ticket).
 * Edit, Close / Reopen and More never fold; the pager never leaves the row.
 *
 * The row is measured, not matched to breakpoints, so the full-width layout
 * setting and the requester column's clamp() width are handled for free.
 * Widths of folded buttons come from the last time they were on the row
 * (reset when the ticket changes). A level is only given back when the row
 * has HYSTERESIS px to spare, so a 1 px resize never flips an item.
 */
export const FOLD_ORDER = ['delete', 'noise', 'macros', 'solution'];
// A resolved or closed ticket: noise and solution are rarely touched any more,
// so they go first.
export const FOLD_ORDER_CLOSED = ['noise', 'solution', 'delete', 'macros'];
export const MAX_FOLD_LEVEL = FOLD_ORDER.length + 1;
export const FOLD_HYSTERESIS = 8;
// Used for a button that has never been measured (folded before first paint).
const FALLBACK_WIDTH = 110;

/** The buttons folded into More at `level`, in fold order. */
export function foldedAt(level, order = FOLD_ORDER) {
  return order.slice(0, Math.max(0, level - 1));
}

/** Whether the chips sit on the action row at `level`. */
export function chipsOnRowAt(level) {
  return level === 0;
}

/**
 * Width the row needs at `level`.
 * m = { fixedWidth, foldWidths: {key: px}, available: [key], chipsWidth,
 *       pagerWidth, gapA (between buttons), gapX (buttons ↔ end cluster),
 *       gapEnd (chips ↔ pager), order (fold order; FOLD_ORDER by default) }
 */
export function neededWidth(level, m) {
  const order = m.order || FOLD_ORDER;
  const folded = new Set(foldedAt(level, order));
  let width = m.fixedWidth || 0;
  for (const key of order) {
    if (!(m.available || []).includes(key) || folded.has(key)) continue;
    width += (m.foldWidths?.[key] || FALLBACK_WIDTH) + (m.gapA || 0);
  }
  const chips = chipsOnRowAt(level) ? (m.chipsWidth || 0) : 0;
  const pager = m.pagerWidth || 0;
  const end = chips + pager + (chips && pager ? (m.gapEnd || 0) : 0);
  if (end > 0) width += (m.gapX || 0) + end;
  return width;
}

/** The roomiest level that fits `m.rowWidth`, with hysteresis against `current`. */
export function computeFoldLevel(m, current = 0, hysteresis = FOLD_HYSTERESIS) {
  for (let level = 0; level <= MAX_FOLD_LEVEL; level += 1) {
    const slack = level < current ? hysteresis : 0;
    if (neededWidth(level, m) + slack <= m.rowWidth) return level;
  }
  return MAX_FOLD_LEVEL;
}

const widthOf = (el) => (el ? el.getBoundingClientRect().width : 0);
const gapOf = (el, fallback) => {
  if (!el || typeof window === 'undefined' || !window.getComputedStyle) return fallback;
  const v = parseFloat(window.getComputedStyle(el).columnGap);
  return Number.isFinite(v) ? v : fallback;
};

/**
 * Measures the row after every render and on resize. Refs:
 *   rowRef     — the action row (its clientWidth is the room);
 *   actionsRef — the buttons group; foldable children carry data-fold="<key>";
 *   chipsRef   — an invisible copy of the chips, always rendered, for their width;
 *   pagerRef   — the pager wrapper (absent when there is no queue).
 * `available` — the fold keys this ticket would show. `resetKey` — the ticket id.
 * `watchKey` — changes when an observed element may have come or gone (the pager).
 * Every observed box (row, buttons, chips copy, pager) re-measures on resize,
 * so a label that grows ("Confirm delete") is caught without measuring on
 * every render of the page.
 * No ResizeObserver (jsdom, old browsers): level 0, as the row was before.
 */
export function useActionFold({ rowRef, actionsRef, chipsRef, pagerRef, available, resetKey, watchKey = '', order = FOLD_ORDER }) {
  const supported = typeof window !== 'undefined' && typeof window.ResizeObserver === 'function';
  const [level, setLevel] = useState(0);
  const [tick, setTick] = useState(0);
  const widthsRef = useRef({});
  const levelRef = useRef(0);
  levelRef.current = level;
  const availableKey = (available || []).join(',');
  const orderKey = (order || FOLD_ORDER).join(',');

  // A new ticket: forget the cached widths and measure everything afresh.
  const resetPendingRef = useRef(false);
  useLayoutEffect(() => {
    widthsRef.current = {};
    if (levelRef.current !== 0) { resetPendingRef.current = true; setLevel(0); }
  }, [resetKey]);

  useEffect(() => {
    if (!supported) return undefined;
    const row = rowRef.current;
    if (!row) return undefined;
    let frame = 0;
    const bump = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setTick((t) => t + 1));
    };
    const ro = new window.ResizeObserver(bump);
    for (const ref of [rowRef, actionsRef, chipsRef, pagerRef]) {
      if (ref?.current) ro.observe(ref.current);
    }
    // Web fonts change every label's width; measure again once they are in.
    document.fonts?.ready?.then(bump).catch(() => {});
    return () => { cancelAnimationFrame(frame); ro.disconnect(); };
  }, [supported, rowRef, actionsRef, chipsRef, pagerRef, resetKey, watchKey]);

  useLayoutEffect(() => {
    if (!supported) return;
    // After a reset, wait for the everything-shown render to measure from.
    if (resetPendingRef.current) {
      if (level !== 0) return;
      resetPendingRef.current = false;
    }
    const row = rowRef.current;
    const actions = actionsRef.current;
    if (!row || !actions) return;
    const gapA = gapOf(actions, 6);
    let fixedWidth = 0;
    let fixedCount = 0;
    for (const child of Array.from(actions.children)) {
      const w = widthOf(child);
      const key = child.getAttribute('data-fold');
      if (key) {
        if (w > 0) widthsRef.current[key] = w;
        continue;
      }
      if (w > 0) { fixedWidth += w; fixedCount += 1; }
    }
    fixedWidth += Math.max(0, fixedCount - 1) * gapA;
    const m = {
      rowWidth: row.clientWidth,
      fixedWidth,
      foldWidths: widthsRef.current,
      available: availableKey ? availableKey.split(',') : [],
      chipsWidth: widthOf(chipsRef?.current),
      pagerWidth: widthOf(pagerRef?.current),
      gapA,
      gapX: gapOf(row, 12),
      gapEnd: 8,
      order: orderKey.split(','),
    };
    if (!m.rowWidth) return;
    const next = computeFoldLevel(m, levelRef.current);
    if (next !== levelRef.current) setLevel(next);
  }, [supported, rowRef, actionsRef, chipsRef, pagerRef, tick, level, resetKey, availableKey, watchKey, orderKey]);

  return {
    level,
    folded: foldedAt(level, orderKey.split(',')),
    chipsOnRow: chipsOnRowAt(level),
    measuring: supported,
  };
}
