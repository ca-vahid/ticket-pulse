import { Link } from 'react-router-dom';
import { Activity, RotateCcw } from 'lucide-react';
import SearchRow from './SearchRow';
import { SkeletonRows } from './SearchBlock';

/**
 * One area of the search results page: its full list (25 a page, "Show 25
 * more" appends), the area's filters as underline tabs (Tickets: Open /
 * Closed / Any; Conversations: Replies & notes / Descriptions / Both) and its
 * footer action (the Tickets list filtered by the text, the Knowledge library).
 */
function FilterTabs({ label, options, value, onPick }) {
  return (
    <div role="group" aria-label={label} className="flex gap-1 overflow-x-auto">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => onPick(o.value)}
            className={`tp-focus-ring min-h-[44px] whitespace-nowrap border-b-2 px-3 text-sm lg:min-h-[36px] ${
              on ? 'border-primary font-semibold text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            {o.label}{o.count ? <span className="ml-1 tabular-nums">{o.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

export default function SearchAreaView({
  area, items, q, countText, scopeNote, loading, error, onRetry, notice, hasMore, onMore, filters, action,
  activeIndex, onFocusRow, showWorkspace,
}) {
  return (
    <section data-testid={`search-area-${area.id}`} aria-labelledby="search-area-title" className="tp-card min-w-0 overflow-hidden rounded-2xl animate-fadeIn">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-3 sm:px-5">
        <h1 id="search-area-title" className="text-lg font-semibold text-foreground">
          {area.title}
          {countText && <span className="ml-1.5 text-sm font-medium text-muted-foreground">· {countText}{scopeNote ? ` ${scopeNote}` : ''}</span>}
        </h1>
        <span className="hidden flex-1 sm:block" />
        {filters && <FilterTabs {...filters} />}
        {action && (
          <Link to={action.to} className="tp-focus-ring inline-flex min-h-[44px] items-center rounded text-[13px] font-semibold text-primary hover:underline lg:min-h-0">
            {action.label} →
          </Link>
        )}
      </div>
      <div className="px-2 py-1 sm:px-3">
        {notice && <p className="px-3 py-2 text-[13px] text-muted-foreground">{notice}</p>}
        {items.map((item, i) => (
          <SearchRow key={item.key} item={item} index={i} q={q} active={i === activeIndex} onFocusRow={onFocusRow} showWorkspace={showWorkspace} />
        ))}
        {loading && <SkeletonRows count={items.length ? 3 : 8} />}
        {error && (
          <p className="flex flex-wrap items-center gap-2 px-3 py-3 text-sm text-muted-foreground">
            Couldn’t search {area.title} right now —
            <button type="button" onClick={onRetry} className="tp-focus-ring inline-flex min-h-[44px] items-center gap-1 rounded font-semibold text-primary hover:underline lg:min-h-0">
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />Retry
            </button>
          </p>
        )}
        {!loading && !error && !items.length && !notice && (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">Nothing in {area.title} for “{q}”.</p>
        )}
      </div>
      {(hasMore || items.length > 0) && (
        <div className="flex flex-wrap items-center justify-center gap-3 border-t border-border px-4 py-3">
          {hasMore && (
            <button
              type="button"
              onClick={onMore}
              disabled={loading}
              className="tp-focus-ring inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-input bg-card px-4 text-sm font-semibold text-primary hover:bg-muted disabled:opacity-60"
            >
              {loading && <Activity className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Show 25 more
            </button>
          )}
          <span className="text-[13px] text-muted-foreground">Showing {items.length}{countText ? ` of ${countText}` : ''}</span>
        </div>
      )}
    </section>
  );
}
