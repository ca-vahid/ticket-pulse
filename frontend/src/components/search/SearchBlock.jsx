import { Activity, RotateCcw } from 'lucide-react';

/**
 * One area on the search results page: heading (title, plain count, a quiet
 * hint, "See all"), then its rows. While the area loads it holds its place
 * with skeleton rows, so a slower area landing never pushes the blocks above
 * it. A failing area says so with Retry; the others stand.
 */
export function SkeletonRows({ count = 3 }) {
  return (
    <div aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex min-h-[52px] items-start gap-3 border-t border-border/60 px-3 py-3 first:border-t-0">
          <span className="tp-search-skeleton h-3.5 w-16 rounded bg-muted" />
          <span className="flex-1 space-y-2">
            <span className="tp-search-skeleton block h-3.5 w-3/4 rounded bg-muted" />
            <span className="tp-search-skeleton block h-3 w-1/2 rounded bg-muted/70" />
          </span>
        </div>
      ))}
    </div>
  );
}

export default function SearchBlock({
  area, countText = '', hint = '', loading = false, error = null, onRetry, notice = null, seeAll = null, skeleton = 3, emptyText = null, children,
}) {
  const headingId = `search-block-title-${area.id}`;
  return (
    <section
      data-testid={`search-block-${area.id}`}
      aria-busy={loading ? 'true' : 'false'}
      aria-labelledby={headingId}
      className="tp-card min-w-0 rounded-2xl px-2 pb-2 pt-3 sm:px-3 animate-fadeIn"
    >
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 px-2 pb-1.5">
        <h2 id={headingId} className="text-[12px] font-semibold uppercase tracking-[0.08em] text-foreground/85">{area.title}</h2>
        {loading ? (
          <Activity className="h-3.5 w-3.5 animate-spin self-center text-muted-foreground" aria-label={`Searching ${area.title}`} />
        ) : countText ? (
          <span className="text-[12px] font-semibold tabular-nums text-muted-foreground">{countText}</span>
        ) : null}
        {hint && <span className="hidden text-[12px] text-muted-foreground sm:inline">{hint}</span>}
        <span className="flex-1" />
        {!loading && !error && seeAll}
      </div>
      {loading ? <SkeletonRows count={skeleton} /> : error ? (
        <p className="flex flex-wrap items-center gap-2 px-3 py-3 text-sm text-muted-foreground">
          Couldn’t search {area.title} right now —
          <button type="button" onClick={onRetry} className="tp-focus-ring inline-flex min-h-[44px] items-center gap-1 rounded font-semibold text-primary hover:underline lg:min-h-0">
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />Retry
          </button>
        </p>
      ) : (
        <>
          {notice && <p className="px-3 py-2 text-[13px] text-muted-foreground">{notice}</p>}
          {children}
          {!notice && emptyText && <p data-testid="search-block-empty" className="px-3 py-2 text-[13px] text-muted-foreground">{emptyText}</p>}
        </>
      )}
    </section>
  );
}
