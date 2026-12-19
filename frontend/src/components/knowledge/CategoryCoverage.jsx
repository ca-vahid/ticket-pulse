import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { knowledgeGrowthAPI } from '../../services/api';

/**
 * Knowledge → Gaps, first section (QA 12-18 #1): the workspace's own
 * categories and subcategories, built from its category tree. Per
 * subcategory: tickets in the last 90 days against the published articles
 * filed there, most tickets with the fewest articles first. Plain counts,
 * no model call. Categories fold; the ones with gaps start open.
 */

const LEVEL = {
  none: { label: 'No article', className: 'text-amber-700 dark:text-amber-300 font-medium' },
  thin: { label: 'Thin', className: 'text-amber-700/90 dark:text-amber-300/90' },
  ok: { label: 'Covered', className: 'text-muted-foreground' },
  quiet: { label: 'Quiet', className: 'text-muted-foreground/75' },
};
const OPEN_FIRST = 3;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "No article" / "Thin: 1 for 30 tickets" / "Covered". */
export function gapWords(row) {
  if (row.level === 'thin') return `Thin: ${row.articles} for ${row.tickets} tickets`;
  return LEVEL[row.level]?.label || '';
}

function CategoryBlock({ category, defaultOpen }) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const rows = category.subcategories.filter((r) => r.tickets || r.articles);
  const quiet = category.subcategories.filter((r) => !r.tickets && !r.articles);
  const max = Math.max(1, ...rows.map((r) => r.tickets));
  return (
    <li data-testid="coverage-category">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((v) => !v)}
          className="tp-focus-ring flex w-full items-center gap-2 px-4 py-3 text-left hover:bg-muted/50 sm:px-5"
        >
          <ChevronRight className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-off:transition-none ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{category.name}</span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {plural(category.tickets, 'ticket')} · {plural(category.articles, 'article')}
            {category.gaps > 0 && <span className="text-amber-700 dark:text-amber-300"> · {plural(category.gaps, 'gap')}</span>}
          </span>
        </button>
      </h3>
      {open && (
        <div id={bodyId} className="pb-3 pl-10 pr-4 sm:pr-5">
          {rows.length > 0 ? (
            <table className="w-full text-left text-[13px]">
              <caption className="sr-only">{category.name}: subcategories by gap</caption>
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="py-1.5 pr-3 font-medium">Subcategory</th>
                  <th scope="col" className="w-16 py-1.5 pr-3 text-right font-medium">Tickets</th>
                  <th scope="col" className="w-16 py-1.5 pr-3 text-right font-medium">Articles</th>
                  <th scope="col" className="hidden w-48 py-1.5 font-medium sm:table-cell">Gap</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {rows.map((r) => (
                  <tr key={r.id ?? 'loose'} data-testid="coverage-subcategory">
                    <th scope="row" className="py-1.5 pr-3 font-normal text-foreground">
                      <span className="block">{r.name}</span>
                      {/* Ticket volume at a glance: a hairline, never a pill. */}
                      <span aria-hidden="true" className="mt-1 block h-0.5 rounded-full bg-muted">
                        <span className={`block h-0.5 rounded-full ${r.level === 'none' || r.level === 'thin' ? 'bg-amber-500/70' : 'bg-primary/40'}`} style={{ width: `${Math.round((r.tickets / max) * 100)}%` }} />
                      </span>
                      <span className={`mt-0.5 block text-xs sm:hidden ${LEVEL[r.level]?.className || ''}`}>{gapWords(r)}</span>
                    </th>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-foreground">{r.tickets}</td>
                    <td className={`py-1.5 pr-3 text-right tabular-nums ${r.articles ? 'text-foreground' : 'text-muted-foreground/60'}`}>{r.articles}</td>
                    <td className={`hidden py-1.5 text-xs sm:table-cell ${LEVEL[r.level]?.className || ''}`}>{gapWords(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="py-1 text-xs text-muted-foreground" data-testid="coverage-category-empty">No tickets and no articles in the last 90 days.</p>
          )}
          {rows.length > 0 && quiet.length > 0 && (
            <p className="mt-1.5 text-xs text-muted-foreground">
              No tickets in 90 days: {quiet.map((r) => r.name).join(', ')}.
            </p>
          )}
          <Link to={`/knowledge/library?c=${category.id}`} className="tp-focus-ring mt-1.5 inline-block rounded text-xs font-medium text-primary hover:underline">
            Open {category.name} in the Library
          </Link>
        </div>
      )}
    </li>
  );
}

/** `refreshKey` above 0 asks the server to work it out again (the tab's Recalculate). */
export default function CategoryCoverage({ refreshKey = 0 }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const first = useRef(true);

  useEffect(() => {
    let cancelled = false;
    const refresh = !first.current && refreshKey > 0;
    first.current = false;
    Promise.resolve().then(() => knowledgeGrowthAPI.categoryCoverage(refresh ? { refresh: 1 } : {}))
      .then((res) => { if (!cancelled) { setData(res?.data || null); setFailed(false); } })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [refreshKey]);

  const categories = data?.categories || [];
  const withGaps = categories.filter((c) => c.gaps > 0).slice(0, OPEN_FIRST).map((c) => c.id);

  return (
    <section className="tp-card overflow-hidden" aria-labelledby="category-coverage-title" data-testid="category-coverage">
      <div className="px-4 pb-3 pt-4 sm:px-5">
        <h2 id="category-coverage-title" className="text-sm font-semibold text-foreground">Your categories, by gap</h2>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          The last {data?.days || 90} days, from this workspace&rsquo;s categories and subcategories: tickets filed there (closed ones count) against the published articles filed there. Most tickets with the fewest articles first.
        </p>
      </div>
      {failed && (
        <p role="alert" className="border-t border-border px-4 py-3 text-xs text-red-700 dark:text-red-300 sm:px-5" data-testid="category-coverage-error">
          The category counts could not be loaded just now.{data ? ' These are the last ones that loaded.' : ' Recalculate to try again.'}
        </p>
      )}
      {!data ? (
        !failed && <p role="status" className="border-t border-border px-4 py-3 text-xs text-muted-foreground sm:px-5">Counting…</p>
      ) : !categories.length ? (
        <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground sm:px-5">This workspace has no categories yet. Once it has some, they show here with their subcategories.</p>
      ) : (
        <>
          <ul className="divide-y divide-border border-t border-border">
            {categories.map((c) => <CategoryBlock key={c.id} category={c} defaultOpen={withGaps.includes(c.id)} />)}
          </ul>
          <p className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground/75 sm:px-5">
            {plural(data.totals?.tickets || 0, 'ticket')} · {plural(data.totals?.articles || 0, 'published article')} · {plural(data.totals?.gaps || 0, 'subcategory', 'subcategories')} with no or thin coverage.
            {' '}&ldquo;Thin&rdquo; is one article for 10 or more tickets.
          </p>
        </>
      )}
    </section>
  );
}
