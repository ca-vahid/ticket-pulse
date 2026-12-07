/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useVisibleInterval } from './useVisibleInterval';

// Perf Phase 1 (6 Dec 2026): the Dashboard's sync poll stops in a hidden tab.
function setHidden(hidden) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('useVisibleInterval', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test('runs now and every interval while visible; pauses when hidden; one run on return', () => {
    const fn = vi.fn();
    renderHook(() => useVisibleInterval(fn, 5000, true));
    expect(fn).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(fn).toHaveBeenCalledTimes(3);

    act(() => setHidden(true));
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(fn).toHaveBeenCalledTimes(3);

    act(() => setHidden(false));
    expect(fn).toHaveBeenCalledTimes(4);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(fn).toHaveBeenCalledTimes(5);
  });

  test('disabled polls nothing; unmount stops it', () => {
    const fn = vi.fn();
    const { rerender, unmount } = renderHook(({ on }) => useVisibleInterval(fn, 5000, on), { initialProps: { on: false } });
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(fn).not.toHaveBeenCalled();
    rerender({ on: true });
    expect(fn).toHaveBeenCalledTimes(1);
    unmount();
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test('a tab that opens hidden waits until it is shown', () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    const fn = vi.fn();
    renderHook(() => useVisibleInterval(fn, 5000, true));
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(fn).not.toHaveBeenCalled();
    act(() => setHidden(false));
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
