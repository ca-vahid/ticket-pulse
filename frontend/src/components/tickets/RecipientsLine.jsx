import { useState } from 'react';
import { Mail } from 'lucide-react';
import { usePeopleResolve } from '../../hooks/usePeopleResolve';
import PersonHoverName from './PersonHoverName';

// Cc visibility (QA 08-05 #3). One quiet, reusable "To / Cc" line used in
// three places: the ticket description card, per-message thread headers, and
// the peek preview. FS shows To and Cc under the subject — we match that
// clarity in our own visual language: text-xs slate, mail icon, and long
// lists truncated to a couple of addresses with an inline "+N more" expand.

/**
 * Normalize a recipients list for display: strings only, deduped
 * (case-insensitive), and RFC "Name <email>" forms (how FS stores To on some
 * tickets) reduced to the bare address.
 */
export function normalizeRecipients(list) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const raw = String(item || '').trim();
    const angled = raw.match(/<([^<>\s]+@[^<>\s]+)>/);
    const value = angled ? angled[1] : raw;
    if (!value || !value.includes('@')) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

/**
 * Initial Cc seed for the reply composer — FS behavior: reply-cc wins when FS
 * recorded one, otherwise the ticket-level cc list. Lowercased, deduped and
 * capped at 10 (the server's cc schema limit). Seed ONLY — user edits are
 * authoritative, and notes/forwards never seed.
 */
export function seedReplyCc(ticket) {
  const source = ticket?.replyCcEmails?.length ? ticket.replyCcEmails : ticket?.ccEmails;
  return normalizeRecipients(source).map((e) => e.toLowerCase()).slice(0, 10);
}

/**
 * Every address the SERVER may union onto a reply's Cc (QA 09-09 #6). The
 * server's safety net reads `ticket.ccEmails`; the composer may have been
 * seeded from `replyCcEmails`. Anything in either that the agent has since
 * taken off the row is a deliberate removal, so both belong here — otherwise
 * an address the agent never saw could be re-added behind their back.
 */
export function ccSourceForReply(ticket) {
  const all = [
    ...normalizeRecipients(ticket?.ccEmails),
    ...normalizeRecipients(ticket?.replyCcEmails),
  ].map((e) => e.toLowerCase());
  return [...new Set(all)];
}

/**
 * QA 12-18 Q1: a known person reads as their name (address in the tooltip and
 * in the card that opens on hover or focus); an unknown address stays as it is.
 */
function RecipientGroup({ label, emails, expanded, visibleCount, people }) {
  const shown = expanded ? emails : emails.slice(0, visibleCount);
  // Plain addresses stay plain text in one run ("a@x.com, b@y.com"); a known person is a name with a card.
  const parts = [];
  shown.forEach((email, i) => {
    if (i > 0) parts.push(', ');
    const person = people[email.toLowerCase()];
    parts.push(person?.name ? <PersonHoverName key={email} email={email} person={person} /> : email);
  });
  return (
    <span className="min-w-0">
      <span className="font-semibold text-muted-foreground/75">{label}:</span>{' '}
      <span className="[overflow-wrap:anywhere]">{parts}</span>
    </span>
  );
}

/**
 * Quiet recipients line: "To: IT Helpdesk · Cc: Jean Example, b@… +2 more".
 * Renders nothing when both lists are empty. `compact` shrinks it for
 * thread-entry headers. `ticketId` lets the names fall back to the name a
 * person sent mail under on this ticket.
 */
export default function RecipientsLine({ to, cc, className = '', compact = false, visibleCount = 2, ticketId = null }) {
  const [expanded, setExpanded] = useState(false);
  const toList = normalizeRecipients(to);
  const ccList = normalizeRecipients(cc);
  const people = usePeopleResolve([...toList, ...ccList], { ticketId });
  if (toList.length === 0 && ccList.length === 0) return null;

  const hiddenCount = Math.max(0, toList.length - visibleCount) + Math.max(0, ccList.length - visibleCount);
  const textSize = compact ? 'text-[11px]' : 'text-xs';
  const iconSize = compact ? 'w-3 h-3' : 'w-3.5 h-3.5';

  return (
    <div className={`flex items-start gap-1.5 ${textSize} text-muted-foreground ${className}`}>
      <Mail className={`${iconSize} mt-0.5 flex-none text-muted-foreground/75`} aria-hidden="true" />
      <span className="min-w-0 leading-relaxed">
        {toList.length > 0 && (
          <RecipientGroup label="To" emails={toList} expanded={expanded} visibleCount={visibleCount} people={people} />
        )}
        {toList.length > 0 && ccList.length > 0 && <span className="text-muted-foreground/50" aria-hidden="true">{' · '}</span>}
        {ccList.length > 0 && (
          <RecipientGroup label="Cc" emails={ccList} expanded={expanded} visibleCount={visibleCount} people={people} />
        )}
        {hiddenCount > 0 && (
          <>
            {' '}
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="tp-focus-ring inline rounded px-0.5 font-semibold text-muted-foreground/75 underline decoration-dotted underline-offset-2 hover:text-blue-600 dark:hover:text-blue-300"
            >
              {expanded ? 'show less' : `+${hiddenCount} more`}
            </button>
          </>
        )}
      </span>
    </div>
  );
}
