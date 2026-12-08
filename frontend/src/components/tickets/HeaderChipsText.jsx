import { Fragment } from 'react';
import { ExternalLink } from 'lucide-react';
import { STATE_CHIP_STYLES, assignmentProvenance, isAdoptedTicket } from './ticketUi';

/**
 * The ticket header's type / origin / mirror / AI chips as quiet text, for the
 * end of the "Created … · last activity …" line when they do not fit on the
 * action row (Dec 2026 header fold): "· Incident · Ticket Pulse · Mirrored
 * #990001 ↗". Same facts as the chips, same links: the mirror number still
 * opens the FreshService copy, the approvals word still opens the tab and an
 * admin's "mirror now" still retries.
 */
export function headerChipParts({ ticket, fsUrl = null, onRetry = null, busy = false, fsEnabled = true, approvalSummary = null, onOpenApprovals = null, isGroupedCopy = false }) {
  if (!ticket) return [];
  const parts = [];
  if (ticket.ticketType) parts.push({ key: 'type', text: ticket.ticketType });
  parts.push({ key: 'origin', text: ticket.origin === 'ticketpulse' ? 'Ticket Pulse' : 'FreshService' });
  if (ticket.isExternal) parts.push({ key: 'external', text: 'External', title: "The requester's email domain is outside this workspace's trusted domains" });
  const mirrorShown = ticket.origin === 'ticketpulse' && fsEnabled && !isAdoptedTicket(ticket) && ticket.mirrorState && ticket.mirrorState !== 'none';
  if (mirrorShown) {
    if (ticket.mirrorState === 'mirrored') {
      const ref = ticket.freshserviceTicketId ? `#${ticket.freshserviceTicketId}` : null;
      parts.push({ key: 'mirror', text: 'Mirrored', ref, href: ref && fsUrl ? fsUrl : null });
    } else {
      const error = ticket.mirrorState === 'error';
      parts.push({
        key: 'mirror',
        text: error ? 'Mirror error' : 'Mirror pending',
        title: error ? (ticket.mirrorError || 'Mirroring to FreshService failed') : 'Queued for the FreshService fallback mirror',
        tone: error ? 'error' : null,
        action: onRetry ? { label: busy ? 'mirroring…' : 'mirror now', onClick: onRetry, disabled: busy } : null,
      });
    }
  }
  const provenance = assignmentProvenance(ticket);
  if (provenance) parts.push({ key: 'provenance', text: provenance.label, title: provenance.title });
  const state = STATE_CHIP_STYLES[ticket.stateChip];
  if (state) parts.push({ key: 'state', text: state.label });
  if (approvalSummary) parts.push({ key: 'approvals', text: approvalSummary.label, onClick: onOpenApprovals, title: 'View approvals' });
  if (ticket.isNoise) parts.push({ key: 'noise', text: isGroupedCopy ? 'Grouped' : 'Noise' });
  if (ticket.sentiment === 'frustrated') parts.push({ key: 'sentiment', text: 'Requester frustrated', title: 'AI classification of the requester’s recent messages. Describes the requester, never the agent.' });
  if (ticket.sentiment === 'positive') parts.push({ key: 'sentiment', text: 'Requester positive', title: 'AI classification of the requester’s recent messages.' });
  return parts;
}

const linkClass = 'tp-focus-ring rounded text-muted-foreground underline-offset-2 hover:text-primary hover:underline';

export default function HeaderChipsText(props) {
  const parts = headerChipParts(props);
  if (!parts.length) return null;
  return (
    <span data-testid="ticket-chips-text">
      {parts.map((p) => (
        <Fragment key={p.key}>
          {' · '}
          <span className={`whitespace-nowrap ${p.tone === 'error' ? 'text-red-700 dark:text-red-300' : ''}`} title={p.title} data-chip={p.key}>
            {p.onClick ? (
              <button type="button" onClick={p.onClick} className={linkClass}>{p.text}</button>
            ) : p.text}
            {p.ref && (p.href ? (
              <>
                {' '}
                <a
                  href={p.href}
                  target="_blank"
                  rel="noreferrer"
                  title={`A fallback copy exists in FreshService — open ${p.ref}`}
                  className={`${linkClass} inline-flex items-center gap-0.5 font-mono`}
                  data-testid="mirror-link-text"
                >
                  {p.ref}<ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </>
            ) : <span className="font-mono">{` ${p.ref}`}</span>)}
            {p.action && (
              <>
                {' '}
                <button type="button" onClick={p.action.onClick} disabled={p.action.disabled} className={`${linkClass} disabled:opacity-60`}>
                  · {p.action.label}
                </button>
              </>
            )}
          </span>
        </Fragment>
      ))}
    </span>
  );
}
