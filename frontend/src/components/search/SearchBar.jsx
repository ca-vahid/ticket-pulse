import { Activity, Search, X } from 'lucide-react';

// Phone (< 640 px): each choice gets its own full-width row, so no label is
// cut ("Open + last 12 months"); from sm up they sit beside the box.
const SELECT = 'tp-focus-ring h-11 w-full min-w-0 basis-full rounded-xl border border-input bg-card px-3 text-sm font-medium text-foreground/85 sm:w-auto sm:basis-auto sm:flex-none';

/**
 * The top of the search results page: the box (Enter submits = a committed
 * search), the scope and history choices, the results line with its key hint,
 * and the polite live region that announces "N results" once every area is in.
 */
export default function SearchBar({
  inputRef, text, onText, onSubmit, onInputKeyDown, onInputFocus,
  canWidenScope, scope, onScope, history, onHistory,
  ready, settled, totalText, areaCount, elapsed, desktop,
}) {
  return (
    <>
      <form role="search" onSubmit={(e) => { e.preventDefault(); onSubmit(); }} className="flex flex-wrap items-center gap-3">
        <label htmlFor="search-page-q" className="sr-only">Search</label>
        <div className="relative min-w-0 flex-[1_1_28rem]">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            id="search-page-q"
            ref={inputRef}
            type="search"
            value={text}
            onChange={(e) => onText(e.target.value)}
            onKeyDown={onInputKeyDown}
            onFocus={onInputFocus}
            placeholder="Search tickets, conversations, Knowledge, people, pages…"
            autoComplete="off"
            enterKeyHint="search"
            className="tp-focus-ring h-12 w-full rounded-2xl border-2 border-primary/70 bg-card pl-12 pr-12 text-base font-medium text-foreground shadow-soft placeholder:font-normal placeholder:text-muted-foreground/75 sm:h-[52px] sm:text-lg [&::-webkit-search-cancel-button]:hidden"
          />
          {text && (
            <button type="button" aria-label="Clear search" onClick={() => { onText(''); inputRef.current?.focus(); }} className="tp-focus-ring absolute right-2 top-1/2 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-xl text-muted-foreground hover:text-foreground">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
        {canWidenScope && (
          <select aria-label="Workspaces" value={scope} onChange={(e) => onScope(e.target.value)} className={SELECT}>
            <option value="ws">This workspace</option>
            <option value="all">All my workspaces</option>
          </select>
        )}
        <select aria-label="History" value={history} onChange={(e) => onHistory(e.target.value)} className={SELECT}>
          <option value="recent">Open + last 12 months</option>
          <option value="all">All history</option>
        </select>
      </form>
      <p className="mt-3 flex flex-wrap items-center gap-x-1.5 px-1 text-[13px] text-muted-foreground">
        {ready && !settled && <Activity className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
        {ready && <span>About <b className="font-semibold text-foreground">{totalText} results</b> across {areaCount} areas{elapsed !== null ? ` · ${elapsed.toFixed(1)} s` : ''}</span>}
        {desktop && <span className="text-muted-foreground/75">· ↑↓ move · Enter open · Space preview · Ctrl+Enter new tab · [ ] switch area · / search</span>}
      </p>
      <p data-testid="search-live" className="sr-only" role="status" aria-live="polite">{settled ? `${totalText} result${totalText === '1' ? '' : 's'}` : ''}</p>
    </>
  );
}
