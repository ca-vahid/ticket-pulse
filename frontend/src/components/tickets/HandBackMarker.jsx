import { ArrowRightLeft } from 'lucide-react';
import { handedOverByName } from '../../utils/handOver';
import { useTicketTime } from './TicketTime';

/**
 * The hand-back line (8 Dec 2026): the requester wrote to us again on a ticket
 * handed over to another team, and it reopened. Same quiet line as the
 * hand-over marker it replaces while the ticket is open:
 *   "Back from Example Team · Alex Example wrote to IT on Dec 8"
 * `handBack` is the ticket payload's (newest returned_from_team row, only while it is
 * newer than the latest hand-over and the ticket is open). The hand-over
 * itself stays in the conversation as its own entry.
 */
export function handBackWords(handBack, technicians = []) {
  if (!handBack) return null;
  const team = String(handBack.teamLabel || '').trim() || 'the other team';
  const writer = String(handBack.fromName || '').trim()
    || handedOverByName(handBack.fromEmail, technicians)
    || 'The requester';
  const ws = String(handBack.workspaceName || '').trim() || 'us';
  return { team, writer, ws };
}

export default function HandBackMarker({ handBack, technicians = [] }) {
  const tt = useTicketTime(); // the ticket page's zone rule (review round 1)
  const words = handBackWords(handBack, technicians);
  if (!words) return null;
  const at = handBack.at ? new Date(handBack.at) : null;
  const when = at && !Number.isNaN(at.getTime()) ? tt.day(handBack.at) : '';
  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground" data-testid="handed-back-marker">
      <ArrowRightLeft className="h-3.5 w-3.5 flex-none text-primary" aria-hidden="true" />
      <span className="font-medium text-foreground/85">Back from {words.team}</span>
      <span title={at ? tt.title(handBack.at) : undefined}>
        · {words.writer} wrote to {words.ws}{when ? ` on ${when}` : ''}
      </span>
    </p>
  );
}
