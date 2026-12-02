import { Link } from 'react-router-dom';
import { MessageCircleQuestion, Reply } from 'lucide-react';
import { timeAgo } from '../tickets/ticketUi';
import { answerLink, askedYouLine } from '../../utils/approvalQuestionWords';

/**
 * QA 12-01 add-on ("approval requesters miss the approvers'
 * questions"). The "asked you a question" banner on the ticket page and the
 * "Waiting for your answer" list on the Approvals page.
 */

const ANSWER_BUTTON = 'tp-focus-ring inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-violet-600 px-2.5 py-1 text-[12px] font-semibold text-white hover:bg-violet-700';

/**
 * The calm banner on a ticket: who asked, when, the question's first words,
 * and "Answer". `onAnswer` opens the Approvals tab at the question.
 */
export function AskedYouBanner({ waiting, onAnswer, className = '' }) {
  if (!waiting) return null;
  const when = waiting.askedAt ? timeAgo(waiting.askedAt) : null;
  return (
    <div
      role="status"
      data-testid="approval-question-banner"
      className={`flex items-start gap-3 rounded-r-lg border-l-2 border-violet-400 bg-violet-50/60 px-3 py-2.5 dark:border-violet-400/70 dark:bg-violet-500/10 ${className}`}
    >
      <MessageCircleQuestion className="mt-0.5 h-4 w-4 flex-shrink-0 text-violet-600 dark:text-violet-300" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] text-foreground">
          <span className="font-semibold">{askedYouLine(waiting.askedByName)}</span>
          {when && <span className="text-muted-foreground" title={new Date(waiting.askedAt).toLocaleString()}> · {when}</span>}
        </p>
        {waiting.excerpt && <p className="mt-0.5 line-clamp-2 break-words text-[13px] text-foreground/85">“{waiting.excerpt}”</p>}
      </div>
      {typeof onAnswer === 'function' && (
        <button type="button" onClick={onAnswer} className={ANSWER_BUTTON}>
          <Reply className="h-3.5 w-3.5" aria-hidden="true" /> Answer
        </button>
      )}
    </div>
  );
}

/** The list at the top of the Approvals page. Nothing when nothing waits. */
export default function WaitingForYourAnswer({ items = [], backState = undefined }) {
  const list = (Array.isArray(items) ? items : []).filter((i) => i && i.ticketId !== null && i.ticketId !== undefined);
  if (!list.length) return null;
  return (
    <section aria-label="Waiting for your answer" data-testid="waiting-for-your-answer" className="tp-card mb-4 overflow-hidden rounded-xl">
      <h2 className="flex items-center gap-2 px-4 pb-2 pt-3 text-sm font-semibold text-foreground sm:px-5">
        <MessageCircleQuestion className="h-4 w-4 text-violet-600 dark:text-violet-300" aria-hidden="true" />
        Waiting for your answer
        <span className="font-normal tabular-nums text-muted-foreground">{list.length}</span>
      </h2>
      <ul>
        {list.map((item) => (
          <li key={`${item.ticketId}-${item.questionId ?? item.approvalId}`} className="flex items-start gap-3 border-t border-border/70 px-4 py-2.5 sm:px-5" data-testid="waiting-for-your-answer-item">
            <div className="min-w-0 flex-1">
              <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-[13.5px]">
                <Link to={`/tickets/${item.ticketId}?tab=approvals`} state={backState} className="tp-focus-ring rounded font-semibold text-primary hover:underline" aria-label={`Open ticket ${item.ticketRef || item.ticketId}`}>
                  {item.ticketRef || `#${item.ticketId}`}
                </Link>
                {item.subject && <span className="min-w-0 truncate font-medium text-foreground" title={item.subject}>{item.subject}</span>}
              </p>
              <p className="mt-0.5 text-[12.5px] text-muted-foreground">
                {String(item.askedByName || '').trim() || 'An approver'} asked you
                {item.askedAt && <span title={new Date(item.askedAt).toLocaleString()}> · {timeAgo(item.askedAt)}</span>}
              </p>
              {item.excerpt && <p className="mt-0.5 line-clamp-2 break-words text-[13px] text-foreground/85">“{item.excerpt}”</p>}
            </div>
            <Link to={answerLink(item)} state={backState} className={ANSWER_BUTTON} aria-label={`Answer the question on ${item.ticketRef || `ticket ${item.ticketId}`}`}>
              <Reply className="h-3.5 w-3.5" aria-hidden="true" /> Answer
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
