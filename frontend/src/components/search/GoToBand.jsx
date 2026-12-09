import { BookOpen, Compass, Ticket } from 'lucide-react';
import { highlightText } from './highlight';
import { rowClick } from './searchItems';

/**
 * "Go to": at most three confident destinations above every block — the
 * ticket whose ref was typed, a Knowledge article that fits well, a page or
 * setting whose name matches. Shown only when there is one.
 */
function describe(item, q) {
  const r = item.row;
  if (item.goto === 'ticket') {
    return {
      Icon: Ticket,
      title: <>{r.displayRef} — {r.subject || '(no subject)'}</>,
      sub: ['Ticket', r.status, r.requesterName].filter(Boolean).join(' · '),
      action: 'Open ticket →',
    };
  }
  if (item.goto === 'knowledge') {
    return {
      Icon: BookOpen,
      title: highlightText(r.title, q),
      sub: ['Knowledge', r.section?.heading ? `Section “${r.section.heading}”` : null, 'strong match'].filter(Boolean).join(' · '),
      action: 'Open article →',
    };
  }
  return { Icon: r.icon || Compass, title: highlightText(r.label, q), sub: r.group, action: 'Page' };
}

function PendingRow() {
  return (
    <div aria-hidden="true" data-testid="search-goto-pending" className="flex min-h-[62px] items-center gap-3 rounded-xl px-3 py-2.5">
      <span className="tp-search-skeleton h-9 w-9 shrink-0 rounded-lg bg-muted" />
      <span className="flex-1 space-y-2">
        <span className="tp-search-skeleton block h-3.5 w-2/3 rounded bg-muted" />
        <span className="tp-search-skeleton block h-3 w-1/3 rounded bg-muted/70" />
      </span>
    </div>
  );
}

/**
 * `entries`, in slot order: real items, or `{ pending: true, key }` for a
 * destination that may still arrive (Knowledge, usually the last area to
 * land; a typed ref's ticket). A pending slot holds a row-sized place, so the
 * band never appears above content the person is already reading.
 */
export default function GoToBand({ entries, q, activeIndex = -1, startIndex = 0, onFocusRow }) {
  if (!entries.length) return null;
  const pending = entries.some((e) => e.pending);
  let real = -1;
  return (
    <section
      aria-labelledby="search-goto-title"
      aria-busy={pending ? 'true' : 'false'}
      data-testid="search-goto"
      className="tp-card rounded-2xl border-blue-200 px-2 pb-2 pt-3 dark:border-blue-400/30 sm:px-3 animate-fadeIn"
    >
      <h2 id="search-goto-title" className="px-2 pb-1.5 text-[12px] font-semibold uppercase tracking-[0.08em] text-primary">Go to</h2>
      <div className="flex flex-col gap-1">
        {entries.map((item) => {
          if (item.pending) return <PendingRow key={item.key} />;
          real += 1;
          const i = real;
          const index = startIndex + i;
          const active = index === activeIndex;
          const { Icon, title, sub, action } = describe(item, q);
          return (
            <a
              key={item.key}
              href={item.href}
              data-testid="search-row"
              data-row-index={index}
              data-active={active ? 'true' : 'false'}
              onClick={rowClick(item)}
              onFocus={() => onFocusRow?.(index)}
              className={`tp-focus-ring flex min-h-[44px] items-center gap-3 rounded-xl px-3 py-2.5 no-underline ${
                active || i === 0 ? 'bg-blue-50 dark:bg-blue-500/15' : 'hover:bg-muted/60'
              } ${active ? 'shadow-[inset_3px_0_0_hsl(var(--primary))]' : ''}`}
            >
              <span className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${i === 0 ? 'bg-blue-100 text-blue-700 dark:bg-blue-500/25 dark:text-blue-200' : 'bg-muted text-muted-foreground'}`}>
                <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold text-foreground">{title}</span>
                <span className="block truncate text-[13px] text-muted-foreground">{sub}</span>
              </span>
              <span className={`hidden shrink-0 text-[13px] sm:inline ${item.goto === 'page' ? 'text-muted-foreground' : 'font-semibold text-primary'}`}>{action}</span>
            </a>
          );
        })}
      </div>
    </section>
  );
}
