import { Clock, Globe, History, SearchX, Sparkles, Ticket } from 'lucide-react';
import { timeAgoShort } from '../tickets/ticketUi';

/** Under 2 characters: say what is needed, then the person's recent searches and tickets. */
export function ShortQuery({ recent = [], recentTickets = [], onSearch, onOpenTicket }) {
  return (
    <div className="tp-card rounded-2xl px-4 py-5 sm:px-6 animate-fadeIn">
      <p className="text-[15px] font-semibold text-foreground">Type at least 2 characters</p>
      <p className="mt-0.5 text-sm text-muted-foreground">Search finds tickets, conversations, Knowledge, people, tasks and pages.</p>
      {recent.length > 0 && (
        <div className="mt-5">
          <h2 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">Recent searches</h2>
          <ul className="mt-1.5">
            {recent.map((r) => (
              <li key={r}>
                <button type="button" onClick={() => onSearch(r)} className="tp-focus-ring flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-2 text-left text-sm text-foreground hover:bg-muted/60 lg:min-h-[36px]">
                  <Clock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 truncate">{r}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {recentTickets.length > 0 && (
        <div className="mt-5">
          <h2 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">Recently viewed</h2>
          <ul className="mt-1.5">
            {recentTickets.map((t) => (
              <li key={t.id}>
                <a
                  href={`/tickets/${t.id}`}
                  onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); onOpenTicket(t.id); }}
                  className="tp-focus-ring flex min-h-[44px] items-center gap-2.5 rounded-lg px-2 text-sm hover:bg-muted/60 lg:min-h-[36px]"
                >
                  <Ticket className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="shrink-0 font-mono text-[12px] font-semibold text-muted-foreground">{t.displayRef || `#${t.id}`}</span>
                  <span className="min-w-0 flex-1 truncate text-foreground">{t.subject || '(no subject)'}</span>
                  {t.at && <span className="shrink-0 text-[12px] text-muted-foreground">{timeAgoShort(new Date(t.at).toISOString())}</span>}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const widenClass = 'tp-focus-ring inline-flex min-h-[44px] items-center gap-1.5 rounded text-sm font-semibold text-primary hover:underline lg:min-h-0';

/** Nothing anywhere: say so plainly, then the widening moves that apply. */
export function NoResults({ q, recentOnly, canWidenScope, onAllHistory, onAllWorkspaces, similarOff }) {
  return (
    <div className="tp-card rounded-2xl px-4 py-6 text-center sm:px-6 animate-fadeIn">
      <SearchX className="mx-auto h-8 w-8 text-muted-foreground/60" aria-hidden="true" />
      <p className="mt-2 text-[15px] font-semibold text-foreground">No results for “{q}”</p>
      {recentOnly && <p className="mt-0.5 text-sm text-muted-foreground">This looked at open tickets and the last 12 months.</p>}
      <div className="mt-3 flex flex-wrap items-center justify-center gap-x-5 gap-y-1">
        {recentOnly && (
          <button type="button" onClick={onAllHistory} className={widenClass}>
            <History className="h-4 w-4" aria-hidden="true" />Search all history
          </button>
        )}
        {canWidenScope && (
          <button type="button" onClick={onAllWorkspaces} className={widenClass}>
            <Globe className="h-4 w-4" aria-hidden="true" />Search all my workspaces
          </button>
        )}
      </div>
      {similarOff && (
        <p className="mt-3 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />Similar meaning is off for this workspace (Settings → Search).
        </p>
      )}
    </div>
  );
}
