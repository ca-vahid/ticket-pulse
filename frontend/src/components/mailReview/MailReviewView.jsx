import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, ArrowLeft, CheckCheck, Keyboard, Link2, MessagesSquare, Trash2, X } from 'lucide-react';
import WaitingRow, { TicketRefLink, WAITING_COLS, WAITING_HEAD } from './WaitingRow';
import { TableHead } from '../approvals/ApprovalRows';
import DoneList from './DoneList';
import LogList from './LogList';
import SkippedList from './SkippedList';
import { MODE_WORD, fmtRef, suggestionSentence } from './mailReviewText';
import { waitingEntries } from './conversationGroups';

/**
 * The line over one conversation's held mail (mail thread gaps, Dec 2026):
 * how many there are, the ticket they most likely belong to, and one button
 * that adds them all to it, oldest first. Text and a rule, no box, no pill.
 */
export function ConversationLine({ entry, busy = false, error = null, onAttachAll }) {
  const { size, ticket } = entry;
  // A closed ticket asks, like a single "Add to ticket": reopen it, or keep it closed.
  const [asking, setAsking] = useState(false);
  const closed = /closed|resolved/i.test(String(ticket?.statusBase || ticket?.status || ''));
  const choose = (reopen) => { setAsking(false); onAttachAll?.(entry, reopen); };
  return (
    <li
      className="border-t border-border/70 bg-muted/40 px-4 py-2 first:border-t-0"
      data-testid="mr-conversation"
      data-conversation={entry.key}
      aria-label={`One conversation: ${size} e-mails`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <MessagesSquare className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="text-sm font-medium text-foreground">One conversation · {size} e-mails</span>
        <span className="text-[12.5px] text-muted-foreground">
          They answer each other{ticket ? <>; most likely <TicketRefLink ticket={ticket} />{ticket.subject ? ` · ${ticket.subject}` : ''}</> : '.'}
        </span>
        {ticket && (
          <button
            type="button"
            disabled={busy}
            aria-expanded={closed ? asking : undefined}
            onClick={() => (closed ? setAsking((v) => !v) : onAttachAll?.(entry))}
            className="tp-focus-ring inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-sm font-semibold text-primary hover:bg-muted disabled:opacity-50 sm:ml-auto"
            data-testid="mr-attach-all"
          >
            <Link2 className="h-4 w-4" aria-hidden="true" />
            {busy ? 'Adding…' : `Attach all ${size} to ${fmtRef(ticket)}`}
          </button>
        )}
      </div>
      {asking && closed && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-testid="mr-attach-all-ask" data-mr-popover>
          <span className="text-[12.5px] text-muted-foreground">{fmtRef(ticket)} is {String(ticket.status || 'closed').toLowerCase()}.</span>
          <button type="button" onClick={() => choose(true)} className="tp-focus-ring h-8 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground hover:bg-primary/90" data-testid="mr-attach-all-reopen">Add and reopen</button>
          <button type="button" onClick={() => choose(false)} className="tp-focus-ring h-8 rounded-lg px-2.5 text-sm font-medium text-foreground/85 hover:bg-muted" data-testid="mr-attach-all-keep">Add, keep it closed</button>
          <button type="button" onClick={() => setAsking(false)} className="tp-focus-ring h-8 rounded-lg px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">Cancel</button>
        </div>
      )}
      {error && <p role="alert" className="mt-1 text-sm text-destructive">{error}</p>}
    </li>
  );
}

/**
 * The Mail review page without its data fetching (pages/MailReview.jsx owns
 * that): the header line, the text tabs, the three lists, the toast and the
 * keyboard hint. Plain text and icons, no pills, no box per row.
 */
export const TABS = [
  { key: 'waiting', label: 'Waiting' },
  { key: 'done', label: 'Done' },
  { key: 'skipped', label: 'Skipped' },
  { key: 'log', label: 'Log' },
];

export const SHORTCUTS = [
  ['J / K', 'next / previous e-mail'],
  ['A', 'accept the suggestion'],
  ['N', 'new ticket'],
  ['D', 'no ticket needed'],
  ['Enter', 'details'],
  ['Esc', 'close'],
  ['?', 'show or hide this list'],
];

const EMPTY = {
  waiting: 'Nothing waiting. Held e-mail shows up here when Ticket Pulse can’t tell which ticket it belongs to.',
  done: 'Nothing was dealt with in the last 14 days.',
};

function Loading({ label }) {
  return (
    <div className="flex justify-center py-14">
      <Activity className="h-7 w-7 animate-spin text-primary motion-off:animate-none" aria-label={label} />
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <span className="whitespace-nowrap">
      {label} <span className="font-semibold tabular-nums text-foreground">{value}</span>
    </span>
  );
}

export function ReviewToast({ toast, onUndo, onDismiss }) {
  if (!toast) return null;
  return (
    <div
      className="fixed inset-x-3 bottom-20 z-[55] mx-auto flex max-w-md items-center gap-3 rounded-xl border border-border bg-card px-4 py-2.5 text-sm text-foreground shadow-soft lg:bottom-6"
      data-testid="mr-toast"
    >
      <span className={`min-w-0 flex-1 ${toast.error ? 'text-red-700 dark:text-red-300' : ''}`}>{toast.text}</span>
      {toast.undoIds?.length > 0 && !toast.error && (
        <button type="button" onClick={() => onUndo?.(toast)} className="tp-focus-ring rounded px-1 font-semibold text-primary hover:underline" data-testid="mr-toast-undo">
          Undo
        </button>
      )}
      <button type="button" onClick={onDismiss} aria-label="Dismiss" className="tp-focus-ring rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export default function MailReviewView({
  workspaceName = '', tab = 'waiting', onTab, meta = {}, isAdmin = false, viewerEmail = '',
  waiting = { rows: null, error: null }, done = { rows: null, error: null }, log = { rows: null, error: null },
  dim = false, focusedId = null, openForm = null, detail = null, detailError = null, rowErrors = {},
  sureRows = [], bulkBusy = false, bulkOpen = false, onBulkToggle, onBulkAccept,
  onFocusRow, onAccept, onOpenForm, onPick, onCreate, onNoTicket, onDetails,
  doneErrors = {}, undoBusyId = null, onUndoDone,
  logFilters = {}, onLogFilter, logStats = null, logHasMore = false, logLoadingMore = false, onLogMore, logOpenIds = [],
  skipped = { rows: null, error: null }, skippedOpenId = null, skippedBusyId = null, skippedErrors = {}, onSkippedOpen, onSkippedAttach,
  filingEnabled = true, filingBusy = false, onFilingChange,
  showKeys = false, onToggleKeys, announce = '',
  conversationBusyKey = null, conversationErrors = {}, onAttachConversation, onRefreshWaiting = null,
  junkRows = [], junkBusy = false, junkOpen = false, onJunkToggle, onJunkDiscard,
}) {
  const mode = meta.mode || 'off';
  const current = tab === 'done' ? done : tab === 'log' ? log : tab === 'skipped' ? skipped : waiting;
  // The header already says how many are waiting; the tab does not repeat it.
  const counts = { done: done.rows?.length };

  return (
    <div data-testid="mail-review">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <h1 className="text-lg font-semibold text-foreground">
          Mail review{workspaceName ? <span className="font-normal text-muted-foreground"> · {workspaceName}</span> : null}
        </h1>
        <p className="flex flex-wrap gap-x-5 gap-y-0.5 text-sm text-muted-foreground sm:ml-auto" data-testid="mr-stats">
          <Stat label="Waiting" value={meta.waiting ?? '–'} />
          <Stat label="Done today" value={meta.doneToday ?? '–'} />
          <Stat label="AI:" value={MODE_WORD[mode] || 'Off'} />
        </p>
      </div>
      <p className="mt-0.5 text-sm text-muted-foreground">
        Held e-mail that Ticket Pulse could not file on its own. Add each one to a ticket, make a new ticket, or say it needs none.
        {' '}<Link to="/tickets" className="tp-focus-ring inline-flex items-center gap-1 rounded text-primary hover:underline"><ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />Tickets</Link>
      </p>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-border">
        <div role="tablist" aria-label="Mail review" className="flex gap-5">
          {TABS.map((t) => {
            const on = t.key === tab;
            const n = counts[t.key];
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                id={`mr-tab-${t.key}`}
                aria-selected={on}
                aria-controls="mr-tabpanel"
                onClick={() => onTab?.(t.key)}
                className={`tp-focus-ring -mb-px rounded-t border-b-2 px-0.5 pb-2 pt-1 text-sm ${on ? 'border-primary font-semibold text-foreground' : 'border-transparent font-medium text-muted-foreground hover:text-foreground'}`}
              >
                {t.label}
                {n !== undefined && n !== null && <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">{n}</span>}
              </button>
            );
          })}
        </div>
        {tab === 'waiting' && (
          <div className="flex flex-wrap items-center gap-1 pb-1">
            {sureRows.length > 0 && (
              <button
                type="button"
                disabled={bulkBusy}
                onClick={onBulkToggle}
                aria-expanded={bulkOpen}
                aria-controls="mr-bulk-summary"
                className="tp-focus-ring inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-primary hover:bg-muted disabled:opacity-50"
                data-testid="mr-bulk"
              >
                <CheckCheck className="h-4 w-4" aria-hidden="true" />
                Accept all sure suggestions ({sureRows.length})
              </button>
            )}
            {junkRows.length > 0 && (
              <button
                type="button"
                disabled={junkBusy}
                onClick={onJunkToggle}
                aria-expanded={junkOpen}
                aria-controls="mr-junk-summary"
                className="tp-focus-ring inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-foreground/85 hover:bg-muted disabled:opacity-50"
                data-testid="mr-junk"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Discard {junkRows.length} as junk
              </button>
            )}
            <button
              type="button"
              onClick={onToggleKeys}
              aria-expanded={showKeys}
              aria-controls="mr-keys"
              className="tp-focus-ring hidden h-8 items-center gap-1.5 rounded-lg px-2.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground sm:inline-flex"
              data-testid="mr-keys-toggle"
            >
              <Keyboard className="h-4 w-4" aria-hidden="true" /> Keyboard
            </button>
          </div>
        )}
      </div>

      {tab === 'waiting' && showKeys && (
        <dl id="mr-keys" className="hidden flex-wrap gap-x-5 gap-y-1 border-b border-border/60 px-3 py-2 text-xs text-muted-foreground sm:flex sm:px-4" data-testid="mr-keys">
          {SHORTCUTS.map(([k, what]) => (
            <div key={k} className="flex gap-1.5">
              <dt className="font-mono font-semibold text-foreground/85">{k}</dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
      )}

      {tab === 'waiting' && bulkOpen && sureRows.length > 0 && (
        <section id="mr-bulk-summary" aria-label="What accepting all sure suggestions will do" data-mr-popover className="border-b border-border/60 px-3 py-3 sm:px-4" data-testid="mr-bulk-summary">
          <p className="text-sm text-foreground">
            This adds {sureRows.length === 1 ? 'this e-mail' : `these ${sureRows.length} e-mails`} to a ticket or makes a new one. Nothing is discarded.
          </p>
          <ul className="mt-1.5 space-y-0.5">
            {sureRows.map((r) => (
              <li key={r.heldId} className="text-sm text-foreground/85 [overflow-wrap:anywhere]">
                <span className="font-medium text-foreground">{suggestionSentence(r.suggestion)}</span>
                <span className="text-muted-foreground"> · {r.from?.name || r.from?.email || 'Unknown sender'}: {r.subject || '(no subject)'}</span>
              </li>
            ))}
          </ul>
          <div className="mt-2.5 flex items-center gap-1.5">
            <button type="button" disabled={bulkBusy} onClick={onBulkAccept} className="tp-focus-ring inline-flex h-8 items-center rounded-lg bg-primary px-3.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50" data-testid="mr-bulk-confirm">
              Accept these {sureRows.length}
            </button>
            <button type="button" onClick={onBulkToggle} className="tp-focus-ring h-8 rounded-lg px-2.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">Cancel</button>
          </div>
        </section>
      )}

      {tab === 'waiting' && junkOpen && junkRows.length > 0 && (
        <section id="mr-junk-summary" role="alertdialog" aria-label="Discard e-mail found in Junk" data-mr-popover className="border-b border-border/60 px-3 py-3 sm:px-4" data-testid="mr-junk-summary">
          <p className="text-sm text-foreground">
            Discard {junkRows.length === 1 ? 'this e-mail' : `these ${junkRows.length} e-mails`} that Outlook put in the Junk folder? No ticket is made. Anything else waiting stays as it is. You can undo this right after.
          </p>
          <ul className="mt-1.5 space-y-0.5">
            {junkRows.slice(0, 8).map((r) => (
              <li key={r.heldId} className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                {r.from?.name || r.from?.email || 'Unknown sender'}: {r.subject || '(no subject)'}
              </li>
            ))}
            {junkRows.length > 8 && <li className="text-sm text-muted-foreground">and {junkRows.length - 8} more</li>}
          </ul>
          <div className="mt-2.5 flex items-center gap-1.5">
            <button type="button" disabled={junkBusy} onClick={onJunkDiscard} className="tp-focus-ring inline-flex h-8 items-center rounded-lg bg-destructive px-3.5 text-sm font-semibold text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50" data-testid="mr-junk-confirm">
              {junkBusy ? 'Discarding…' : `Discard ${junkRows.length}`}
            </button>
            <button type="button" onClick={onJunkToggle} className="tp-focus-ring h-8 rounded-lg px-2.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">Cancel</button>
          </div>
        </section>
      )}

      <div
        id="mr-tabpanel"
        role="tabpanel"
        aria-labelledby={`mr-tab-${tab}`}
        aria-busy={dim || undefined}
        className={`pt-1 ${dim ? 'opacity-60' : ''}`}
        data-testid="mr-panel"
      >
        {current.error && <p role="alert" className="px-3 py-3 text-sm text-red-700 dark:text-red-300 sm:px-4">{current.error}</p>}
        {current.rows === null && !current.error && <Loading label="Loading held e-mail" />}

        {tab === 'waiting' && waiting.rows && (
          waiting.rows.length === 0 ? (
            !waiting.error && <p className="px-3 py-12 text-center text-sm text-muted-foreground sm:px-4" data-testid="mr-empty">{EMPTY.waiting}</p>
          ) : (
            <div className="tp-card mt-3 rounded-xl" data-testid="mr-table">
              <TableHead cols={WAITING_COLS} labels={WAITING_HEAD} />
              <ul aria-label="Held e-mail waiting for a decision" data-testid="mr-waiting">
                {waitingEntries(waiting.rows).map((entry) => {
                  const row = (item, inConversation = false) => (
                    <WaitingRow
                      key={item.heldId}
                      item={item}
                      mode={mode}
                      inConversation={inConversation}
                      onRefresh={onRefreshWaiting}
                      focused={item.heldId === focusedId}
                      error={rowErrors[item.heldId] || null}
                      openForm={openForm && openForm.heldId === item.heldId ? openForm.kind : null}
                      detail={detail && detail.heldId === item.heldId ? detail : null}
                      detailError={openForm && openForm.heldId === item.heldId ? detailError : null}
                      viewerEmail={viewerEmail}
                      onFocus={onFocusRow}
                      onAccept={onAccept}
                      onOpenForm={onOpenForm}
                      onPick={onPick}
                      onCreate={onCreate}
                      onNoTicket={onNoTicket}
                      onDetails={onDetails}
                    />
                  );
                  if (entry.type === 'row') return row(entry.item);
                  return (
                    <Fragment key={entry.key}>
                      <ConversationLine
                        entry={entry}
                        busy={conversationBusyKey === entry.key}
                        error={conversationErrors[entry.key] || null}
                        onAttachAll={onAttachConversation}
                      />
                      {entry.items.map((item) => row(item, true))}
                    </Fragment>
                  );
                })}
              </ul>
            </div>
          )
        )}

        {tab === 'done' && done.rows && (
          done.rows.length === 0
            ? !done.error && <p className="px-3 py-12 text-center text-sm text-muted-foreground sm:px-4">{EMPTY.done}</p>
            : <DoneList rows={done.rows} errors={doneErrors} busyId={undoBusyId} onUndo={onUndoDone} onDetails={onDetails} />
        )}

        {tab === 'skipped' && skipped.rows && (
          <SkippedList
            rows={skipped.rows}
            openId={skippedOpenId}
            busyId={skippedBusyId}
            errors={skippedErrors}
            onOpen={onSkippedOpen}
            onAttach={onSkippedAttach}
            isAdmin={isAdmin}
            filingEnabled={filingEnabled}
            filingBusy={filingBusy}
            onFilingChange={onFilingChange}
          />
        )}

        {tab === 'log' && log.rows && (
          <div className="pt-2">
            <LogList
              rows={log.rows}
              filters={logFilters}
              onFilter={onLogFilter}
              stats={logStats}
              hasMore={logHasMore}
              loadingMore={logLoadingMore}
              onLoadMore={onLogMore}
              isAdmin={isAdmin}
              initialOpenIds={logOpenIds}
            />
          </div>
        )}
      </div>

      <p className="sr-only" role="status" aria-live="polite" data-testid="mr-live">{announce}</p>
    </div>
  );
}
