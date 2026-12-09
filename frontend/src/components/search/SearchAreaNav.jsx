import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity } from 'lucide-react';

/**
 * The areas of the search results page with their counts. Desktop (≥ 1024 px):
 * a quiet sticky list. Below that: an underline tab strip that scrolls
 * sideways on its own (the page never does). Counts are plain text; an area
 * with nothing is dimmed but stays listed, so people learn it exists.
 *
 * areas: [{ id, title, short, countText, loading, empty, note? }] — `note`
 * (e.g. "from 3 characters") stands in for the count of an area not searched.
 */
/**
 * Arrow keys walk the areas while one has focus (↑/↓ in the list; ←/→ too on
 * the tab strip); Enter (native) or Space opens the focused area.
 */
function areaKeys(nextKeys, prevKeys) {
  return (e) => {
    const links = [...e.currentTarget.querySelectorAll('a')];
    const i = links.indexOf(e.target);
    if (i < 0) return;
    if (nextKeys.includes(e.key) || prevKeys.includes(e.key)) {
      e.preventDefault();
      const step = nextKeys.includes(e.key) ? 1 : -1;
      links[(i + step + links.length) % links.length].focus();
    } else if (e.key === ' ') {
      e.preventDefault();
      links[i].click();
    }
  };
}
const LIST_KEYS = areaKeys(['ArrowDown'], ['ArrowUp']);
const TAB_KEYS = areaKeys(['ArrowRight', 'ArrowDown'], ['ArrowLeft', 'ArrowUp']);

const EDGE = 16; // px of breathing room when the active tab is scrolled into view

/**
 * Phone tab strip. It scrolls sideways on its own; while more tabs sit past
 * the right edge a fade in the page's own background colour (token, so dark
 * mode follows) says so, and the active tab is scrolled into view whenever
 * it changes.
 */
function AreaTabs({ areas, active, hrefFor }) {
  const navRef = useRef(null);
  const [moreRight, setMoreRight] = useState(false);
  const measure = useCallback(() => {
    const nav = navRef.current;
    if (!nav) return;
    setMoreRight(nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1);
  }, []);
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure, areas]);
  useEffect(() => {
    const nav = navRef.current;
    const tab = nav?.querySelector('a[aria-current="page"]');
    if (!nav || !tab) return;
    const left = tab.offsetLeft;
    const right = left + tab.offsetWidth;
    if (left < nav.scrollLeft) nav.scrollLeft = Math.max(0, left - EDGE);
    else if (right > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = right - nav.clientWidth + EDGE;
    measure();
  }, [active, measure]);
  return (
    <div className="relative -mx-4 border-b border-border">
      <nav ref={navRef} onScroll={measure} aria-label="Result areas" data-testid="search-area-tabs" className="relative overflow-x-auto px-4 settings-scrollbar">
        <ul className="flex min-w-max gap-5" onKeyDown={TAB_KEYS}>
          {areas.map((a) => {
            const on = a.id === active;
            return (
              <li key={a.id}>
                <Link
                  to={hrefFor(a.id)}
                  aria-current={on ? 'page' : undefined}
                  className={`tp-focus-ring inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap border-b-2 text-sm ${
                    on ? 'border-primary font-semibold text-primary' : `border-transparent ${a.empty ? 'text-muted-foreground/60' : 'text-foreground/85'} hover:text-foreground`
                  }`}
                >
                  <span>{a.short}</span>
                  {a.note
                    ? <span className="text-[11px] text-muted-foreground/75">{a.note}</span>
                    : a.loading ? <Activity className="h-3 w-3 animate-spin" aria-hidden="true" /> : <span className="tabular-nums text-muted-foreground">{a.countText}</span>}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      {moreRight && (
        <span aria-hidden="true" data-testid="search-area-tabs-fade" className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-background to-background/0" />
      )}
    </div>
  );
}

export default function SearchAreaNav({ areas, active, hrefFor, desktop = true, footnote = null }) {
  if (!desktop) return <AreaTabs areas={areas} active={active} hrefFor={hrefFor} />;
  return (
    <nav aria-label="Result areas" data-testid="search-area-list" className="tp-card sticky top-20 rounded-2xl p-2">
      <ul className="space-y-0.5" onKeyDown={LIST_KEYS}>
        {areas.map((a) => {
          const on = a.id === active;
          return (
            <li key={a.id}>
              <Link
                to={hrefFor(a.id)}
                aria-current={on ? 'page' : undefined}
                className={`tp-focus-ring flex min-h-[40px] items-center justify-between gap-3 rounded-lg px-3 text-sm ${
                  on
                    ? 'bg-blue-50 font-semibold text-blue-700 dark:bg-blue-500/15 dark:text-blue-200'
                    : `${a.empty ? 'text-muted-foreground/60' : 'text-foreground/85'} hover:bg-muted/60 hover:text-foreground`
                }`}
              >
                {/* Not searched at this length: the note sits under the title, no count. */}
                <span className="py-1.5">
                  {a.title}
                  {a.note && <span className="block text-[11px] font-normal text-muted-foreground/75">{a.note}</span>}
                </span>
                {a.note ? null : a.loading
                  ? <Activity className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden="true" />
                  : <span className={`text-[12px] font-semibold tabular-nums ${on ? '' : 'text-muted-foreground'}`}>{a.countText}</span>}
              </Link>
            </li>
          );
        })}
      </ul>
      {footnote && <p className="mx-2 mt-2 border-t border-border pt-2.5 text-[12px] leading-relaxed text-muted-foreground">{footnote}</p>}
    </nav>
  );
}
