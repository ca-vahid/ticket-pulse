/**
 * Which edge a dropdown panel should hang from so it stays on screen
 * (QA 11-27 #1): a panel anchored to its trigger's right edge runs off the
 * left of the page when the toolbar wraps and the trigger lands at the start
 * of a line. Right-aligned is the default (the filters usually sit at the end
 * of a toolbar); it flips to left-aligned only when right-aligned would cross
 * the viewport's left margin.
 *
 * @param {DOMRect|{left:number,right:number}|null} rect the trigger's bounding rect
 * @param {number} panelWidth the panel's width in px
 * @param {{ viewportWidth?: number, margin?: number }} [opts]
 * @returns {'left'|'right'}
 */
export function popoverSide(rect, panelWidth, { viewportWidth, margin = 8 } = {}) {
  if (!rect || !Number.isFinite(rect.right) || !Number.isFinite(panelWidth)) return 'right';
  const vw = Number.isFinite(viewportWidth) ? viewportWidth
    : (typeof window !== 'undefined' ? window.innerWidth : Infinity);
  const width = Math.min(panelWidth, Math.max(0, vw - 2 * margin));
  return rect.right - width < margin ? 'left' : 'right';
}

/** The panel's width for a Tailwind `w-[min(<rem>rem,calc(100vw-2rem))]` class. */
export function cappedPanelWidth(rem, viewportWidth) {
  const vw = Number.isFinite(viewportWidth) ? viewportWidth
    : (typeof window !== 'undefined' ? window.innerWidth : 1024);
  return Math.min(rem * 16, vw - 32);
}
