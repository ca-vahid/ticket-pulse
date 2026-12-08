import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * The ticket header's action row folds instead of wrapping (Dec 2026).
 *
 * Levels, from roomy to tight:
 *   0  everything on the row: the buttons, the type / origin / mirror / AI
 *      chips and the queue pager;
 *   1  the chips leave the row for the created line (as quiet text);
 *   2+ buttons fold into More, one per level, in FOLD_ORDER (FOLD_ORDER_CLOSED
 *      on a resolved or closed ticket).
 * Edit, Reopen (and Close on an open ticket) and More never fold; the pager
 * never leaves the row. When even the tightest level does not fit (a 360 px
 * phone), `overflowing` says so and the row may wrap, so More stays reachable.
 *
 * The row is measured, not matched to breakpoints, so the full-width layout
 * setting and the requester column's clamp() width are handled for free.
 * A level is only given back with HYSTERESIS px to spare, so a 1 px resize
 * never flips an item, and nothing moves while a foldable button is pointed
 * at or focused, or while the caller says `frozen` (Delete's "Confirm
 * delete"), so a widening label never slides another button under the cursor.
 */
export const FOLD_ORDER = ['delete', 'noise', 'macros', 'article', 'solution'];
// A resolved or closed ticket: Close (beside Reopen on a resolved ticket) goes
// first, then noise / article / solution, which are rarely touched any more.
export const FOLD_ORDER_CLOSED = ['close', 'noise', 'article', 'solution', 'delete', 'macros'];
export const FOLD_HYSTERESIS = 8;
// Below this row width the viewers' line shows as the eye and count only.
export const NARROW_ROW = 560;
// Used for a button that has never been measured (folded before first paint).
const FALLBACK_WIDTH = 110;

/** The tightest level for a fold order. */
export function maxFoldLevel(order = FOLD_ORDER) {
  return order.length + 1;
}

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
    const w = m.foldWidths?.[key] ?? FALLBACK_WIDTH;
    if (w > 0) width += w + (m.gapA || 0);
  }
  const chips = chipsOnRowAt(level) ? (m.chipsWidth || 0) : 0;
  const pager = m.pagerWidth || 0;
  const end = chips + pager + (chips && pager ? (m.gapEnd || 0) : 0);
  if (end > 0) width += (m.gapX || 0) + end;
  return width;
}

/** The roomiest level that fits `m.rowWidth`, with hysteresis against `current`. */
export function computeFoldLevel(m, current = 0, hysteresis = FOLD_HYSTERESIS) {
  const max = maxFoldLevel(m.order || FOLD_ORDER);
  for (let level = 0; level <= max; level += 1) {
    const slack = level < current ? hysteresis : 0;
    if (neededWidth(level, m) + slack <= m.rowWidth) return level;
  }
  return max;
}

const widthOf = (el) => (el ? el.getBoundingClientRect().width : 0);
const gapOf = (el, fallback) => {
  if (!el || typeof window === 'undefined' || !window.getComputedStyle) return fallback;
  const v = parseFloat(window.getComputedStyle(el).columnGap);
  return Number.isFinite(v) ? v : fallback;
};
const NODES = ['row', 'actions', 'chips', 'pager'];
const inFold = (el) => Boolean(el?.closest?.('[data-fold]'));
const isHovered = (el) => {
  try { return el.matches(':hover'); } catch { return false; }
};

/**
 * Returns callback refs for
 *   rowRef     — the action row (its clientWidth is the room);
 *   actionsRef — the buttons group; foldable children carry data-fold="<key>";
 *   chipsRef   — an invisible copy of the chips, for their width;
 *   pagerRef   — the pager wrapper (absent when there is no queue).
 * Callback refs, so a header that remounts (another ticket opened in place,
 * with a loading state between) is observed again at once.
 *
 * Options: `available` — the fold keys this ticket shows; `resetKey` — the
 * ticket id (forgets every cached width); `remeasureKey` — changes when a
 * button's idle label may have changed width (noise / solution toggled);
 * `order` — the fold order; `frozen` — hold the level (Delete armed);
 * `noMeasure` — keys whose current width is not their idle width.
 * Without ResizeObserver (jsdom, old browsers): level 0, as the row was before.
 */
export function useActionFold({
  available = [], resetKey = null, remeasureKey = '', order = FOLD_ORDER, frozen = false, noMeasure = [],
} = {}) {
  const supported = typeof window !== 'undefined' && typeof window.ResizeObserver === 'function';
  const [level, setLevel] = useState(0);
  const [narrow, setNarrow] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const [fontsTick, setFontsTick] = useState(0);

  const nodes = useRef({ row: null, actions: null, chips: null, pager: null });
  const widthsRef = useRef({});
  const levelRef = useRef(0);
  levelRef.current = level;
  const roRef = useRef(null);
  const rafRef = useRef(0);
  const lastPointerRef = useRef('mouse'); // the last pointerdown's type
  const deferredRef = useRef(false); // a level change waited for the hold to end
  const resetPendingRef = useRef(false); // waiting for the everything-shown render
  const resetQueuedRef = useRef(false); // a re-measure waited for the hold to end
  const overRef = useRef(false);

  const availableKey = (available || []).join(',');
  const orderKey = (order || FOLD_ORDER).join(',');
  const noMeasureKey = (noMeasure || []).join(',');
  const opts = useRef({});
  opts.current = { availableKey, orderKey, noMeasureKey, frozen };

  // The hold is read from the page each time, never kept as flags that an
  // event may fail to clear (a focused button that turns disabled or unmounts
  // fires no focusout; a touch fires no mouseleave). Touch never holds.
  const held = () => {
    if (opts.current.frozen) return true;
    const actions = nodes.current.actions;
    if (!actions || !actions.isConnected) return false;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (active && !active.disabled && actions.contains(active) && inFold(active)) return true;
    if (lastPointerRef.current === 'touch') return false;
    return Array.from(actions.querySelectorAll('[data-fold]')).some((el) => isHovered(el));
  };

  const measure = useCallback(() => {
    const { row, actions, chips, pager } = nodes.current;
    if (!row || !actions || !row.isConnected) return;
    if (resetPendingRef.current) {
      if (levelRef.current !== 0) return;
      resetPendingRef.current = false;
    }
    const { availableKey: av, orderKey: ord, noMeasureKey: skip } = opts.current;
    const skipKeys = skip ? skip.split(',') : [];
    const gapA = gapOf(actions, 6);
    let fixedWidth = 0;
    let fixedCount = 0;
    for (const child of Array.from(actions.children)) {
      const w = widthOf(child);
      const key = child.getAttribute('data-fold');
      if (key) {
        if (!skipKeys.includes(key)) widthsRef.current[key] = w;
        continue;
      }
      if (w > 0) { fixedWidth += w; fixedCount += 1; }
    }
    fixedWidth += Math.max(0, fixedCount - 1) * gapA;
    const m = {
      rowWidth: row.clientWidth,
      fixedWidth,
      foldWidths: widthsRef.current,
      available: av ? av.split(',') : [],
      chipsWidth: widthOf(chips),
      pagerWidth: widthOf(pager),
      gapA,
      gapX: gapOf(row, 12),
      gapEnd: 8,
      order: ord.split(','),
    };
    if (!m.rowWidth) return;
    const current = levelRef.current;
    let next = computeFoldLevel(m, current);
    if (next !== current && held()) { deferredRef.current = true; next = current; }
    const max = maxFoldLevel(m.order);
    // Wrapping starts as soon as the tightest level does not fit, and ends
    // only with HYSTERESIS px to spare.
    const tight = neededWidth(max, m);
    const over = next === max && (overRef.current ? tight + FOLD_HYSTERESIS > m.rowWidth : tight > m.rowWidth);
    overRef.current = over;
    setNarrow((v) => (v === (m.rowWidth < NARROW_ROW) ? v : !v));
    setOverflowing((v) => (v === over ? v : over));
    if (next !== current) setLevel(next);
  }, []);

  const schedule = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => measure());
  }, [measure]);

  // Show everything once, measure every button at its idle width, fold again
  // — before paint, so nothing flashes. Waits while a button is held.
  const remeasure = useCallback(() => {
    if (held()) { resetQueuedRef.current = true; return; }
    resetQueuedRef.current = false;
    if (levelRef.current !== 0) { resetPendingRef.current = true; setLevel(0); } else schedule();
  }, [schedule]);

  const release = useCallback(() => {
    if (held()) return;
    if (resetQueuedRef.current) remeasure();
    else if (deferredRef.current) { deferredRef.current = false; schedule(); }
  }, [remeasure, schedule]);

  const observe = useCallback(() => {
    if (!supported) return;
    if (!roRef.current) roRef.current = new window.ResizeObserver(() => schedule());
    roRef.current.disconnect();
    for (const name of NODES) {
      const el = nodes.current[name];
      if (el) roRef.current.observe(el);
    }
    schedule();
  }, [supported, schedule]);

  // The hold is read when it matters; these events only say "look again"
  // once the pointer or focus may have left (a frame later, when the page
  // has settled on the new focus).
  const listeners = useRef(null);
  if (!listeners.current) {
    let frame = 0;
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => release()); };
    listeners.current = {
      pointerdown: (e) => { lastPointerRef.current = e.pointerType || 'mouse'; if (e.pointerType === 'touch') later(); },
      // A mouse back after a touch counts again.
      pointermove: (e) => { if (e.pointerType && e.pointerType !== 'touch') lastPointerRef.current = e.pointerType; },
      leave: later,
      focusout: later,
    };
  }

  const refFor = useCallback((name) => (el) => {
    const prev = nodes.current[name];
    if (prev === el) return;
    if (name === 'actions') {
      const l = listeners.current;
      if (prev) {
        prev.removeEventListener('pointerdown', l.pointerdown);
        prev.removeEventListener('pointermove', l.pointermove);
        prev.removeEventListener('mouseleave', l.leave);
        prev.removeEventListener('focusout', l.focusout);
      }
      if (el) {
        el.addEventListener('pointerdown', l.pointerdown);
        el.addEventListener('pointermove', l.pointermove);
        el.addEventListener('mouseleave', l.leave);
        el.addEventListener('focusout', l.focusout);
      }
    }
    nodes.current[name] = el;
    observe();
    // The row mounts last (its children's refs come first): measure now, in
    // the commit, so a remounted header never paints one unfolded frame.
    if (name === 'row' && el) measure();
  }, [observe, measure]);
  const [refs] = useState(() => ({}));
  if (!refs.row) {
    refs.row = refFor('row');
    refs.actions = refFor('actions');
    refs.chips = refFor('chips');
    refs.pager = refFor('pager');
  }

  // Web fonts change every label's width: measure again once they are in.
  useEffect(() => {
    if (!supported) return undefined;
    let alive = true;
    document.fonts?.ready?.then(() => { if (alive) setFontsTick((t) => t + 1); }).catch(() => {});
    return () => { alive = false; };
  }, [supported]);

  // The observer's own lifetime. The setup observes again, so React 18
  // StrictMode's effect double-run (setup, cleanup, setup) leaves it watching.
  useEffect(() => {
    if (!supported) return undefined;
    observe();
    return () => { cancelAnimationFrame(rafRef.current); roRef.current?.disconnect(); };
  }, [supported, observe]);

  // A new ticket forgets every width; a changed label or font re-measures.
  const firstRef = useRef(true);
  useLayoutEffect(() => {
    if (!supported) return;
    widthsRef.current = {};
    deferredRef.current = false;
    if (firstRef.current) { firstRef.current = false; return; }
    remeasure();
  }, [supported, resetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const remeasureFirst = useRef(true);
  useLayoutEffect(() => {
    if (!supported) return;
    if (remeasureFirst.current) { remeasureFirst.current = false; return; }
    remeasure();
  }, [supported, remeasureKey, fontsTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Measure before paint whenever what the row shows may have changed (a
  // narrow row also shrinks the viewers to their eye).
  useLayoutEffect(() => {
    if (!supported) return;
    if (!frozen) release();
    measure();
  }, [supported, level, narrow, availableKey, orderKey, frozen, measure, release]);

  return {
    rowRef: refs.row,
    actionsRef: refs.actions,
    chipsRef: refs.chips,
    pagerRef: refs.pager,
    level,
    folded: foldedAt(level, orderKey.split(',')),
    chipsOnRow: chipsOnRowAt(level),
    narrow,
    overflowing,
    measuring: supported,
  };
}
