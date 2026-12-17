import { useCallback, useEffect, useRef, useState } from 'react';
import { Pencil, X } from 'lucide-react';

/**
 * The tools on a pasted picture (review round 1, UI Design): hover or focus a
 * picture in the composer and a small toolbar floats over its top-left corner —
 * "Annotate" (the host opens the markup editor and swaps the picture under the
 * same name) and "Remove" (the picture and its marker leave the text).
 *
 * Keyboard: the picture is focusable (tabindex 0); focusing it shows the
 * toolbar, whose buttons come next in the tab order; Delete or Backspace on a
 * focused picture removes it; Escape hides the toolbar. Used by both editors,
 * which say how to remove a picture (`onRemove(name, img)`).
 */
export default function PastedPictureTools({ frameRef, onAnnotate = null, onRemove }) {
  const [active, setActive] = useState(null); // { name, top, left }
  const hideTimer = useRef(null);
  const toolbarRef = useRef(null);
  const activeImg = useRef(null);
  // The editors pass a new function each render; the listeners read the latest.
  const removeRef = useRef(onRemove);
  removeRef.current = onRemove;

  const place = useCallback((img) => {
    const frame = frameRef.current;
    if (!frame || !img) return;
    const name = img.getAttribute('data-tp-img');
    if (!name) return;
    const f = frame.getBoundingClientRect();
    const r = img.getBoundingClientRect();
    activeImg.current = img;
    setActive({ name, top: Math.max(0, r.top - f.top + 4), left: Math.max(0, r.left - f.left + 4) });
  }, [frameRef]);

  const cancelHide = () => { if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null; } };
  const hideSoon = useCallback(() => {
    cancelHide();
    hideTimer.current = setTimeout(() => {
      if (toolbarRef.current?.contains(document.activeElement)) return;
      setActive(null);
      activeImg.current = null;
    }, 250);
  }, []);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const pictureOf = (target) => (target && target.closest ? target.closest('img[data-tp-img]') : null);
    const onOver = (e) => {
      const img = pictureOf(e.target);
      if (img) { cancelHide(); place(img); } else if (!toolbarRef.current?.contains(e.target)) hideSoon();
    };
    const onFocusIn = (e) => {
      const img = pictureOf(e.target);
      if (img) { cancelHide(); place(img); }
    };
    const onFocusOut = (e) => {
      if (frame.contains(e.relatedTarget) && (pictureOf(e.relatedTarget) || toolbarRef.current?.contains(e.relatedTarget))) return;
      hideSoon();
    };
    const onKey = (e) => {
      const img = pictureOf(e.target);
      if (img && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        e.stopPropagation();
        removeRef.current?.(img.getAttribute('data-tp-img'), img);
        setActive(null);
        activeImg.current = null;
      } else if (e.key === 'Escape' && (img || toolbarRef.current?.contains(e.target))) {
        setActive(null);
      }
    };
    frame.addEventListener('mouseover', onOver);
    frame.addEventListener('mouseleave', hideSoon);
    frame.addEventListener('focusin', onFocusIn);
    frame.addEventListener('focusout', onFocusOut);
    frame.addEventListener('keydown', onKey);
    return () => {
      frame.removeEventListener('mouseover', onOver);
      frame.removeEventListener('mouseleave', hideSoon);
      frame.removeEventListener('focusin', onFocusIn);
      frame.removeEventListener('focusout', onFocusOut);
      frame.removeEventListener('keydown', onKey);
      cancelHide();
    };
  }, [frameRef, place, hideSoon]);

  if (!active) return null;
  const buttonClass = 'tp-focus-ring inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-foreground/85 hover:bg-muted';
  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={`Picture ${active.name}`}
      data-testid="picture-tools"
      className="absolute z-20 flex items-center gap-0.5 rounded-md border border-border bg-card p-0.5 shadow-soft animate-fadeIn"
      style={{ top: active.top, left: active.left }}
      onMouseEnter={cancelHide}
      onMouseLeave={hideSoon}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== activeImg.current) hideSoon(); }}
    >
      {onAnnotate && (
        <button type="button" className={buttonClass} onMouseDown={(e) => e.preventDefault()} onClick={() => { onAnnotate(active.name); setActive(null); }}>
          <Pencil className="h-3 w-3" aria-hidden="true" /> Annotate
        </button>
      )}
      <button
        type="button"
        className={`${buttonClass} hover:text-destructive`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => { removeRef.current?.(active.name, activeImg.current); setActive(null); activeImg.current = null; }}
      >
        <X className="h-3 w-3" aria-hidden="true" /> Remove
      </button>
    </div>
  );
}
