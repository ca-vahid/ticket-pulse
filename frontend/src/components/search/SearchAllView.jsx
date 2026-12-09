import { Link } from 'react-router-dom';
import GoToBand from './GoToBand';
import SearchBlock from './SearchBlock';
import SearchRow from './SearchRow';
import { BLOCK_ROWS } from './useAreaSummaries';
import { ticketsTextHref } from './searchItems';

// Text links and buttons: a 44 px touch target below the desktop layout.
const LINK_TARGET = 'tp-focus-ring inline-flex min-h-[44px] items-center rounded text-[13px] font-semibold text-primary hover:underline lg:min-h-0';
const FULL_WIDTH = new Set(['tickets', 'conversations', 'similar', 'knowledge']);

/**
 * The All results view: the Go to band, then one block per area in the fixed
 * order (the four big areas full width, the small ones in a grid), then one
 * line naming the areas that found nothing, with the ways to widen the search.
 * Row indexes run in render order (band first) for the keyboard.
 *
 * blocks: [{ area, result, items, countText, hasAny }] in display order.
 */
export default function SearchAllView({
  q, bandEntries, gotoCount, blocks, hrefFor, activeIndex, onFocusRow, showWorkspace,
  settled, emptyAreas, recentOnly, canWidenScope, onAllHistory, onAllWorkspaces,
}) {
  let index = gotoCount;
  const block = ({ area: a, result: r, items, countText, hasAny }) => {
    const start = index;
    index += items.length;
    return (
      <SearchBlock
        key={a.id}
        area={a}
        countText={countText}
        hint={a.hint}
        loading={r.loading}
        error={r.error}
        onRetry={r.retry}
        skeleton={BLOCK_ROWS}
        notice={a.id === 'similar' && r.unavailable ? 'Similar meaning is unavailable right now.' : null}
        emptyText={items.length === 0 ? `Nothing in ${a.title} for “${q}”.` : null}
        seeAll={hasAny ? <Link to={hrefFor(a.id)} className={LINK_TARGET}>See all {countText} →</Link> : null}
      >
        {items.map((item, i) => (
          <SearchRow key={item.key} item={item} index={start + i} q={q} active={start + i === activeIndex} onFocusRow={onFocusRow} showWorkspace={showWorkspace} />
        ))}
      </SearchBlock>
    );
  };
  const wide = blocks.filter((b) => FULL_WIDTH.has(b.area.id));
  const small = blocks.filter((b) => !FULL_WIDTH.has(b.area.id));
  return (
    <>
      <GoToBand entries={bandEntries} q={q} activeIndex={activeIndex} onFocusRow={onFocusRow} />
      {wide.map(block)}
      {small.length > 0 && <div className="grid gap-5 xl:grid-cols-2">{small.map(block)}</div>}
      {settled && emptyAreas.length > 0 && (
        <div data-testid="search-empty-line" className="flex flex-wrap items-center gap-x-3 px-1 text-[13px] text-muted-foreground">
          <span>Nothing in {emptyAreas.map((a) => a.title).join(', ').replace(/, ([^,]*)$/, ' or $1')} for “{q}”.</span>
          {recentOnly && <button type="button" onClick={onAllHistory} className={LINK_TARGET}>Search all history</button>}
          {canWidenScope && <button type="button" onClick={onAllWorkspaces} className={LINK_TARGET}>Search all my workspaces</button>}
          <Link to={ticketsTextHref(q)} className={LINK_TARGET}>Filter the Tickets list by this text</Link>
        </div>
      )}
    </>
  );
}
