import { Lock, UsersRound } from 'lucide-react';
import { handedOverByName } from '../../utils/handOver';
import { useTicketTime } from './TicketTime';

/**
 * The Assignee slot of a ticket handed over to another team (DS hand-over,
 * Dec 2026): the team, not a person, owns it now, so the picker is replaced by
 * a locked card. Reopening the ticket clears the hand-over and unlocks it
 * (utils/handOverMarker on the server).
 *
 * size 'md' — ticket page / preview panel; 'sm' — a queue row.
 */
export default function HandedOverAssignee({ team, at = null, by = null, technicians = [], size = 'md', className = '' }) {
  // The ticket page's zone rule (review round 1); the browser's on a queue row.
  const tt = useTicketTime();
  if (!team) return null;
  const who = handedOverByName(by, technicians);
  const when = at ? new Date(at) : null;
  const whenText = when && !Number.isNaN(when.getTime())
    ? tt.day(at)
    : null;
  const detail = ['Handed over', whenText, who ? `by ${who}` : null].filter(Boolean).join(' ');
  const lockHint = 'Locked while handed over. Reopen the ticket to take it back.';

  if (size === 'sm') {
    return (
      <span
        className={`inline-flex min-w-0 max-w-full items-center gap-1.5 py-1 pl-1 pr-2 text-xs ${className}`}
        title={`${team} · ${detail}. ${lockHint}`}
        data-testid="handed-over-assignee"
      >
        <span className="grid h-6 w-6 flex-none place-items-center rounded-md bg-primary/10 text-primary" aria-hidden="true">
          <UsersRound className="h-3.5 w-3.5" />
        </span>
        <span className="truncate font-medium text-foreground/85">{team}</span>
        <Lock className="h-3 w-3 flex-none text-muted-foreground/60" aria-hidden="true" />
        <span className="sr-only">{detail}. {lockHint}</span>
      </span>
    );
  }

  return (
    <div
      className={`rounded-lg border border-border/60 bg-muted/40 px-2.5 py-2 ${className}`}
      role="group"
      aria-label={`Assignee: ${team}, handed over. ${lockHint}`}
      data-testid="handed-over-assignee"
    >
      <div className="flex items-center gap-2.5">
        <span className="grid h-8 w-8 flex-none place-items-center rounded-lg bg-primary/10 text-primary" aria-hidden="true">
          <UsersRound className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-foreground">{team}</span>
          <span className="block truncate text-xs text-muted-foreground" title={when ? tt.title(at) : undefined}>{detail}</span>
        </span>
        <Lock className="h-3.5 w-3.5 flex-none text-muted-foreground/60" aria-hidden="true" />
      </div>
      <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground/75">Reopen the ticket to take it back.</p>
    </div>
  );
}
