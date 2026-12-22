import { useCallback, useEffect, useRef, useState } from 'react';

const EDITABLE = 'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]';

/**
 * Keyboard for the search results page.
 *  - `/` (outside a text field) focuses the page's search box — caught before
 *    the header's own "/" so the page box wins on this page.
 *  - `↓` in the box moves into the results; `↑` / `↓` walk every row of the
 *    view (Go to band first); `↑` on the first row returns to the box.
 *  - `Enter` opens the row (a ticket: its full page), `Ctrl/⌘+Enter` opens it
 *    in a new tab; `Space` or `Shift+Enter` previews a ticket in the peek panel.
 *  - `Esc` returns to the box. `[` / `]` switch to the previous / next area.
 *
 * The highlight follows its ROW (kept by key), so an area that lands late and
 * adds rows above never moves it to a different result.
 *
 * Rows render with `data-row-index={i}` inside `containerRef`.
 */
export default function useResultsKeyboard({ items, inputRef, containerRef, onArea, enabled = true }) {
  const [activeKey, setActiveKey] = useState(null);
  const activeIndex = activeKey ? items.findIndex((item) => item.key === activeKey) : -1;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const onAreaRef = useRef(onArea);
  onAreaRef.current = onArea;

  const focusRow = useCallback((i) => {
    const list = itemsRef.current;
    if (i < 0 || i >= list.length) return;
    setActiveKey(list[i].key);
    containerRef.current?.querySelector(`[data-row-index="${i}"]`)?.focus();
  }, [containerRef]);

  const toBox = useCallback(() => {
    setActiveKey(null);
    inputRef.current?.focus();
  }, [inputRef]);

  useEffect(() => {
    if (!enabled) return undefined;
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target?.closest?.(EDITABLE)) return;
      if (e.key === '/') {
        e.preventDefault();
        e.stopPropagation();
        setActiveKey(null);
        inputRef.current?.focus();
        inputRef.current?.select?.();
      } else if (e.key === '[' || e.key === ']') {
        e.preventDefault();
        onAreaRef.current?.(e.key === ']' ? 1 : -1);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [enabled, inputRef]);

  const onInputKeyDown = useCallback((e) => {
    if (e.key === 'ArrowDown' && itemsRef.current.length) {
      e.preventDefault();
      focusRow(0);
    }
  }, [focusRow]);

  const onResultsKeyDown = useCallback((e) => {
    if (e.key === 'Escape') { e.preventDefault(); toBox(); return; }
    const raw = e.target?.getAttribute?.('data-row-index');
    if (raw === null || raw === undefined) return;
    const i = Number(raw);
    if (e.key === 'ArrowDown') { e.preventDefault(); focusRow(Math.min(i + 1, itemsRef.current.length - 1)); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); if (i <= 0) toBox(); else focusRow(i - 1); return; }
    // QA 12-21: Space or Shift+Enter previews a ticket row (the peek panel); other rows open.
    if (e.key === ' ' || e.key === 'Spacebar' || (e.key === 'Enter' && e.shiftKey)) {
      e.preventDefault();
      const item = itemsRef.current[i];
      if (item?.preview) item.preview();
      else item?.open({ newTab: false });
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      itemsRef.current[i]?.open({ newTab: Boolean(e.ctrlKey || e.metaKey) });
    }
  }, [focusRow, toBox]);

  const onFocusRow = useCallback((i) => {
    const item = itemsRef.current[i];
    if (item) setActiveKey(item.key);
  }, []);

  const clearActive = useCallback(() => setActiveKey(null), []);

  return { activeIndex, onInputKeyDown, onResultsKeyDown, onFocusRow, clearActive };
}
