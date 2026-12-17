import { ArrowRightLeft, Lock } from 'lucide-react';

import { entryMeta } from '../../utils/threadEntryMeta';
import { useTicketTime } from './TicketTime';

/**
 * A hand-over in the ticket conversation (DS hand-over, Nov 2026): one quiet
 * event card, centred like the approval cards —
 *   "Handed over to <team> by <agent> · forwarded with N files · requester notified · closed"
 * ("requester not notified …" when no notice went: the row is off, or no workflow is on)
 * with the note to the team under it. Private: only the team sees it.
 * Reads the entry's rawPayload { teamLabel, to, files, requesterNotified,
 * requesterNotice, closed, note, failedSteps }; an older or partial payload falls back to the
 * entry text.
 */
// rawPayload.requesterNotice: 'sent' (the row says to tell the requester and a
// "Handed over to another team" workflow is on), 'no_workflow', 'off_for_team'.
const NOTICE_WORDS = Object.freeze({
  sent: 'requester notified',
  no_workflow: 'requester not notified (no hand-over notice workflow on)',
  off_for_team: 'requester not notified',
});

export function isHandOverEntry(entry) {
  return entry?.eventType === 'handover';
}

export function handOverCardParts(entry) {
  const raw = entryMeta(entry);
  const files = Number.isFinite(Number(raw.files)) ? Number(raw.files) : (Array.isArray(raw.forwardedAttachments) ? raw.forwardedAttachments.length : 0);
  const facts = [
    `forwarded with ${files === 0 ? 'no files' : `${files} file${files === 1 ? '' : 's'}`}`,
    NOTICE_WORDS[raw.requesterNotice] || (raw.requesterNotified === true ? NOTICE_WORDS.sent : NOTICE_WORDS.off_for_team),
    raw.closed === true ? 'closed' : (raw.closed === false ? 'not closed' : null),
  ].filter(Boolean);
  return {
    team: raw.teamLabel || 'another team',
    by: entry?.actorName || entry?.actorEmail || 'Ticket Pulse',
    to: Array.isArray(raw.to) ? raw.to : (Array.isArray(raw.forwardTo) ? raw.forwardTo : []),
    facts,
    note: typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim() : null,
    failed: Array.isArray(raw.failedSteps) && raw.failedSteps.length > 0,
  };
}

export default function HandOverEventCard({ entry }) {
  const tt = useTicketTime();
  const parts = handOverCardParts(entry);
  return (
    <li className="flex justify-center">
      <div className="relative w-full max-w-[92%] overflow-hidden rounded-2xl border border-border bg-card pl-5 pr-4 py-3.5 shadow-subtle" data-testid="hand-over-card">
        <span className="absolute inset-y-0 left-0 w-1 bg-primary" aria-hidden="true" />
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <ArrowRightLeft className="h-4 w-4 flex-none text-primary" aria-hidden="true" />
          <p className="min-w-0 text-sm text-foreground">
            <span className="font-semibold">Handed over to {parts.team}</span>
            <span className="text-muted-foreground"> by </span>
            <span className="font-medium">{parts.by}</span>
            {parts.facts.map((fact) => (
              <span key={fact} className="text-muted-foreground"> · {fact}</span>
            ))}
          </p>
          <span className="ml-auto flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground/75" title={tt.title(entry.occurredAt)}>
            <Lock className="h-3 w-3" aria-label="Only your team sees this" />
            {tt.ago(entry.occurredAt)}
          </span>
        </div>
        {parts.to.length > 0 && (
          <p className="mt-1 text-xs text-muted-foreground">To {parts.to.join(', ')}</p>
        )}
        {parts.note && (
          <p className="mt-2 whitespace-pre-line break-words text-sm text-foreground/85">{parts.note}</p>
        )}
        {parts.failed && (
          <p className="mt-2 text-xs text-amber-700 dark:text-amber-200">Not every step worked after the forward went out. Check the status and the assignee.</p>
        )}
      </div>
    </li>
  );
}
