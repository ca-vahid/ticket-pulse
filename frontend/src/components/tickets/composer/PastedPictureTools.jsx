import { useCallback, useEffect, useRef, useState } from 'react';
import { Pencil, X } from 'lucide-react';

/**
 * The tools on a pasted picture (review round 1, UI Design): hover or focus a
 * picture in the composer and a small toolbar floats over its top-left corner —
 * "Annotate" (the host opens the markup editor and swaps the picture under the
 * same name) and "Remove" (the picture and its marker leave the text).
 *
 * Keyboard (review round 2): the toolbar comes right after the editor in the
 * DOM (so Tab from the editor reaches it). On a focused picture, Enter or F10
 * moves focus into the toolbar; Left / Right (and Home / End) move between its
 * buttons (one tab stop, roving tabindex); Escape goes back to the picture;
 * Delete or Backspace removes the focused picture. These keys are taken in
 * the capture phase and go no further (the editor never also deletes a
 * character or inserts a line). The toolbar stays while focus is in it.
 * After Annotate or Remove, focus returns to the editor at the picture's place
 * (`onRemove` / `onAnnotate` do that, per editor).
 */
export default function PastedPictureTools({ frameRef, onAnnotate = null, onRemove }) {
  const [active, setActive] = useState(null); // { name, top, left }
  const [current, setCurrent] = useState(0); // the button with the tab stop
  const hideTimer = useRef(null);
  const toolbarRef = useRef(null);
  const activeImg = useRef(null);
  // The editors pass new functions each render; the listeners read the latest.
  const removeRef = useRef(onRemove);
  removeRef.current = onRemove;
  const annotateRef = useRef(onAnnotate);
  annotateRef.current = onAnnotate;

  const place = useCallback((img) => {
    const frame = frameRef.current;
    if (!frame || !img) return;
    const name = img.getAttribute('data-tp-img');
    if (!name) return;
    const f = frame.getBoundingClientRect();
    const r = img.getBoundingClientRect();
    activeImg.current = img;
    setActive((prev) => {
      const next = { name, top: Math.max(0, r.top - f.top + 4), left: Math.max(0, r.left - f.left + 4) };
      return prev && prev.name === next.name && prev.top === next.top && prev.left === next.left ? prev : next;
    });
  }, [frameRef]);

  const cancelHide = () => { if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null; } };
  const hide = useCallback(() => { cancelHide(); setActive(null); setCurrent(0); }, []);
  const hideSoon = useCallback(() => {
    cancelHide();
    hideTimer.current = setTimeout(() => {
      if (toolbarRef.current?.contains(document.activeElement)) return;
      if (activeImg.current && document.activeElement === activeImg.current) return;
      setActive(null);
      setCurrent(0);
      activeImg.current = null;
    }, 250);
  }, []);

  const buttons = () => Array.from(toolbarRef.current?.querySelectorAll('button') || []);
  const focusButton = (index) => {
    const list = buttons();
    if (!list.length) return;
    const i = (index + list.length) % list.length;
    setCurrent(i);
    list[i].focus();
  };
  const backToPicture = () => {
    const img = activeImg.current;
    if (img && img.isConnected) img.focus();
  };

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const pictureOf = (target) => (target && target.closest ? target.closest('img[data-tp-img]') : null);
    const inToolbar = (target) => Boolean(target && toolbarRef.current?.contains(target));
    const onOver = (e) => {
      const img = pictureOf(e.target);
      if (img) { cancelHide(); place(img); } else if (!inToolbar(e.target)) hideSoon();
    };
    const onFocusIn = (e) => {
      const img = pictureOf(e.target);
      if (img) { cancelHide(); place(img); } else if (inToolbar(e.target)) cancelHide();
    };
    const onFocusOut = (e) => {
      if (pictureOf(e.relatedTarget) || inToolbar(e.relatedTarget)) return;
      hideSoon();
    };
    // Capture phase: before the editor (ProseMirror / contentEditable) sees the key.
    const onKey = (e) => {
      const img = pictureOf(e.target);
      if (img) {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          e.stopPropagation();
          removeRef.current?.(img.getAttribute('data-tp-img'), img);
          hide();
          activeImg.current = null;
        } else if ((e.key === 'Enter' || e.key === 'F10') && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
          // Ctrl/Cmd+Enter (send) and other modified keys pass through to the composer.
          e.preventDefault();
          e.stopPropagation();
          place(img);
          // The toolbar is drawn on focus; reach its first button once it is there.
          setTimeout(() => focusButton(0), 0);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          hide();
        }
      }
    };
    frame.addEventListener('mouseover', onOver);
    frame.addEventListener('mouseleave', hideSoon);
    frame.addEventListener('focusin', onFocusIn);
    frame.addEventListener('focusout', onFocusOut);
    frame.addEventListener('keydown', onKey, true);
    return () => {
      frame.removeEventListener('mouseover', onOver);
      frame.removeEventListener('mouseleave', hideSoon);
      frame.removeEventListener('focusin', onFocusIn);
      frame.removeEventListener('focusout', onFocusOut);
      frame.removeEventListener('keydown', onKey, true);
      cancelHide();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameRef, place, hideSoon, hide]);

  const onToolbarKey = (e) => {
    const list = buttons();
    const at = Math.max(0, list.indexOf(document.activeElement));
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); focusButton(at + 1); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); focusButton(at - 1); }
    else if (e.key === 'Home') { e.preventDefault(); e.stopPropagation(); focusButton(0); }
    else if (e.key === 'End') { e.preventDefault(); e.stopPropagation(); focusButton(list.length - 1); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setCurrent(0); backToPicture(); }
  };

  if (!active) return null;
  const buttonClass = 'tp-focus-ring inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-foreground/85 hover:bg-muted';
  const annotate = () => {
    const { name } = active;
    hide();
    annotateRef.current?.(name);
  };
  const remove = () => {
    const { name } = active;
    const img = activeImg.current;
    hide();
    activeImg.current = null;
    removeRef.current?.(name, img);
  };
  const tabFor = (i) => (i === current ? 0 : -1);
  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={`Picture ${active.name}`}
      aria-orientation="horizontal"
      data-testid="picture-tools"
      className="absolute z-20 flex items-center gap-0.5 rounded-md border border-border bg-card p-0.5 shadow-soft animate-fadeIn"
      style={{ top: active.top, left: active.left }}
      onMouseEnter={cancelHide}
      onMouseLeave={hideSoon}
      onKeyDown={onToolbarKey}
    >
      {onAnnotate && (
        <button type="button" tabIndex={tabFor(0)} className={buttonClass} onMouseDown={(e) => e.preventDefault()} onClick={annotate}>
          <Pencil className="h-3 w-3" aria-hidden="true" /> Annotate
        </button>
      )}
      <button
        type="button"
        tabIndex={tabFor(onAnnotate ? 1 : 0)}
        className={`${buttonClass} hover:text-destructive`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={remove}
      >
        <X className="h-3 w-3" aria-hidden="true" /> Remove
      </button>
    </div>
  );
}
