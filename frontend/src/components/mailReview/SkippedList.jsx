import { useId } from 'react';
import { ChevronDown } from 'lucide-react';
import { agoWords, formatPacificWhen } from '../../utils/ticketDates';
import { Switch } from '../ui/switch';
import { TicketRefLink } from './WaitingRow';
import TicketPickPopover from './TicketPickPopover';
import { skipSentence } from './mailReviewText';

/**
 * Mail review → Skipped (28 Nov 2026): e-mail intake left alone on purpose in
 * the last 14 days (the mailbox's own mail, automatic replies, meeting invites).
 * Each row says why, the ticket it points at when its reply headers or a TP-n
 * reference name one, and "Add to ticket…". A reply the team mailbox sent itself
 * is added as the team's reply and never reopens the ticket; any other mail is
 * added the way held mail is (a closed ticket asks first). Plain rows, no pills.
 */
const VIA_WORDS = {
  threading_headers: 'It answers this ticket’s e-mail',
  notification_delivery: 'It answers this ticket’s e-mail',
  workflow_mail_ref: 'It answers this ticket’s e-mail',
  plus_address: 'Sent to this ticket’s reply address',
  plus_address_fs: 'Sent to this ticket’s reply address',
  tp_ref: 'Its subject names this ticket',
};
export const viaWords = (via) => VIA_WORDS[via] || 'It names this ticket';

const QUIET = 'tp-focus-ring inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-sm font-medium text-foreground/85 hover:bg-muted disabled:opacity-50';

/** The workspace switch, for admins: on by default. */
export function SelfSendFilingSwitch({ enabled = true, busy = false, onChange }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4 border-b border-border/60 px-3 py-3 sm:px-4" data-testid="mr-self-send-switch">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-medium text-foreground">File replies sent from a team mailbox in Outlook</label>
        <p className="mt-0.5 text-[12.5px] leading-snug text-muted-foreground">
          A reply someone sends as the team mailbox, with the mailbox on Cc, is added to the ticket it answers as the team’s reply.
          Nothing is sent again and the ticket keeps its status. Off: such e-mail is skipped and listed here.
        </p>
      </div>
      <Switch id={id} checked={enabled !== false} disabled={busy} onCheckedChange={(v) => onChange?.(v)} />
    </div>
  );
}

function SkippedRow({ item, open = false, busy = false, error = null, onOpen, onAttach }) {
  const sender = item.from?.name || item.from?.email || 'Unknown sender';
  const hint = item.suggestedTicket || null;
  const ownSend = item.skip?.ownSend === true;
  // Ticket Pulse's own send is never added as a reply (the server refuses it too).
  const ours = item.skip?.sentByTicketPulse === true;
  return (
    <li className="relative px-3 py-3 hover:bg-muted/40 sm:px-4" data-testid="mr-skipped-row" data-held-id={item.heldId}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="min-w-0 shrink-0 truncate text-sm text-foreground/85 max-sm:flex-1" title={item.from?.email || undefined}>{sender}</span>
        <span className="min-w-0 text-sm font-medium text-foreground max-sm:order-3 max-sm:basis-full max-sm:[overflow-wrap:anywhere] sm:flex-1 sm:truncate">
          {item.subject || '(no subject)'}
        </span>
        <time dateTime={item.receivedAt || undefined} title={agoWords(item.receivedAt) || undefined} className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
          {formatPacificWhen(item.receivedAt)}
        </time>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground [overflow-wrap:anywhere]" data-testid="mr-skipped-why">
          {skipSentence(item)}
          {item.mailbox && <> · to {item.mailbox}</>}
          {hint && !ours && (
            <span className="text-foreground/85" data-testid="mr-skipped-hint">
              {' '}· {viaWords(hint.via)}: <TicketRefLink ticket={hint} />
            </span>
          )}
        </p>
        {!ours && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onOpen?.(item, !open)}
            aria-expanded={open}
            className={QUIET}
            data-testid="mr-skipped-add"
          >
            Add to ticket… <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
      {ownSend && open && (
        <p className="mt-1 text-[12.5px] text-muted-foreground" data-testid="mr-skipped-own-note">
          Added as the team’s reply from {item.mailbox || 'the mailbox'}. Nothing is sent and the ticket keeps its status.
        </p>
      )}
      {error && <p role="alert" className="mt-1 text-sm text-red-700 dark:text-red-300" data-testid="mr-skipped-error">{error}</p>}
      {open && !ours && (
        <div className="sm:relative">
          <TicketPickPopover
            title="Add to a ticket"
            listLabel="Suggested"
            emptyText="It names no ticket. Search for one above."
            suggestedNote={hint ? viaWords(hint.via) : ''}
            suggested={hint}
            candidates={hint ? [{ ticket: hint, why: [] }] : []}
            askReopen={!ownSend}
            onPick={(ticket, reopen) => onAttach?.(item, ticket, reopen)}
            onClose={() => onOpen?.(item, false)}
          />
        </div>
      )}
    </li>
  );
}

export default function SkippedList({
  rows, openId = null, busyId = null, errors = {}, onOpen, onAttach,
  isAdmin = false, filingEnabled = true, filingBusy = false, onFilingChange,
}) {
  return (
    <div data-testid="mr-skipped">
      {isAdmin && <SelfSendFilingSwitch enabled={filingEnabled} busy={filingBusy} onChange={onFilingChange} />}
      {rows.length === 0 ? (
        <p className="px-3 py-12 text-center text-sm text-muted-foreground sm:px-4" data-testid="mr-skipped-empty">Nothing was skipped in the last 14 days.</p>
      ) : (
        <ul className="divide-y divide-border/60" aria-label="E-mail intake skipped">
          {rows.map((item) => (
            <SkippedRow
              key={item.heldId}
              item={item}
              open={openId === item.heldId}
              busy={busyId === item.heldId}
              error={errors[item.heldId] || null}
              onOpen={onOpen}
              onAttach={onAttach}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
