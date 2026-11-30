import { describe, expect, test } from 'vitest';
import { cappedPanelWidth, popoverSide } from './popoverAlign';

describe('popoverSide (QA 11-27 #1: category list cut off on the left)', () => {
  test('a trigger at the end of the toolbar keeps the panel right-aligned', () => {
    expect(popoverSide({ left: 1300, right: 1420 }, 448, { viewportWidth: 1440 })).toBe('right');
  });

  test('a trigger at the start of a wrapped toolbar line flips the panel to the left edge', () => {
    // The QA screenshot: the Categories button at x≈130–290 with a 28rem (448 px) panel.
    expect(popoverSide({ left: 128, right: 290 }, 448, { viewportWidth: 1440 })).toBe('left');
  });

  test('exactly at the margin stays right-aligned', () => {
    expect(popoverSide({ left: 300, right: 456 }, 448, { viewportWidth: 1440, margin: 8 })).toBe('right');
  });

  test('a phone-width viewport caps the panel width before deciding', () => {
    // 390 px wide: the panel is capped at 374 px; a trigger ending at 386 fits right-aligned.
    expect(popoverSide({ left: 300, right: 386 }, 448, { viewportWidth: 390 })).toBe('right');
    expect(popoverSide({ left: 10, right: 120 }, 448, { viewportWidth: 390 })).toBe('left');
  });

  test('missing measurements fall back to right-aligned', () => {
    expect(popoverSide(null, 448)).toBe('right');
  });

  test('cappedPanelWidth mirrors w-[min(Nrem,calc(100vw-2rem))]', () => {
    expect(cappedPanelWidth(28, 1440)).toBe(448);
    expect(cappedPanelWidth(28, 390)).toBe(358);
  });
});
