import {
  BookOpen, Building2, CheckSquare, Compass, ExternalLink, Eye, MessageSquareText,
} from 'lucide-react';
import { PersonAvatar, formatDay, timeAgoShort } from '../tickets/ticketUi';
import { highlightText, snippetText } from './highlight';
import { rowClick } from './searchItems';

/**
 * One row of the search results page. A real link (`href`) so middle-click,
 * Ctrl/⌘-click and "copy link" behave; a plain click runs `item.open()`.
 * QA 12-21: a ticket row's click opens the full ticket at once (no wait for a
 * possible double click); the preview (peek panel) is the row's eye button,
 * Space or Shift+Enter. Rows from another workspace always go through
 * `open()`: it switches workspace first.
 */

const CLOSED = /^(resolved|closed|deleted|spam)$/i;
const WAITING = /^(pending|waiting|on hold|parked)/i;

function statusDot(status) {
  if (!status) return 'bg-muted-foreground/40';
  if (CLOSED.test(status)) return 'bg-muted-foreground/50';
  if (WAITING.test(status)) return 'bg-amber-500';
  return 'bg-emerald-500';
}

const dot = (status) => <span className={`mt-1.5 hidden h-2.5 w-2.5 shrink-0 rounded-full sm:block ${statusDot(status)}`} aria-hidden="true" />;
const Ref = ({ children }) => <span className="shrink-0 font-mono text-[12px] font-semibold text-muted-foreground sm:min-w-[76px] sm:pt-0.5 sm:text-[13px] sm:text-foreground/85">{children}</span>;
const Title = ({ children }) => <span className="block text-[15px] font-medium leading-snug text-foreground [overflow-wrap:anywhere]">{children}</span>;
const Sub = ({ children }) => <span className="mt-0.5 block truncate text-[13px] text-muted-foreground">{children}</span>;
const Meta = ({ children }) => <span className="shrink-0 whitespace-nowrap text-[12px] text-muted-foreground sm:pt-0.5 sm:text-right">{children}</span>;
const Glyph = ({ icon: Icon }) => (
  <span className="mt-0.5 hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground sm:inline-flex">
    <Icon className="h-4 w-4" aria-hidden="true" />
  </span>
);

function join(...parts) {
  return parts.filter((p) => p !== null && p !== undefined && p !== '' && p !== false);
}
function dotted(parts) {
  return parts.map((p, i) => <span key={i}>{i > 0 ? ' · ' : ''}{p}</span>);
}

function TicketBody({ item, q, showWorkspace }) {
  const t = item.row;
  const fit = item.kind === 'similar' && Number.isFinite(Number(t.score)) ? `fit ${Math.round(Number(t.score) * 100)}%` : null;
  const people = t.requesterName || t.assigneeName ? `${t.requesterName || 'Someone'} → ${t.assigneeName || 'unassigned'}` : null;
  return (
    <>
      {dot(t.status)}
      <Ref>{t.displayRef}</Ref>
      <span className="min-w-0 flex-1">
        <Title>{item.kind === 'similar' ? (t.subject || '(no subject)') : highlightText(t.subject || '(no subject)', q)}</Title>
        <Sub>{dotted(join(t.status, people, fit, showWorkspace && t.workspaceName))}</Sub>
      </span>
      <Meta>{t.createdAt ? timeAgoShort(t.createdAt) : ''}</Meta>
    </>
  );
}

function ConversationBody({ item, showWorkspace }) {
  const c = item.row;
  const who = c.where === 'description' ? 'Description' : (c.authorName || 'Someone');
  return (
    <>
      <span className="mt-1 hidden shrink-0 text-muted-foreground/75 sm:block"><MessageSquareText className="h-4 w-4" aria-hidden="true" /></span>
      <Ref>{c.displayRef}</Ref>
      <span className="min-w-0 flex-1">
        <Title>{c.subject || '(no subject)'}</Title>
        <span className="mt-0.5 block text-[13px] leading-snug text-muted-foreground [overflow-wrap:anywhere]">
          <span className="font-medium text-foreground/85">{who}</span>{showWorkspace && c.workspaceName ? ` · ${c.workspaceName}` : ''} · …{snippetText(c.snippet)}…
        </span>
      </span>
      <Meta>{c.at ? formatDay(c.at) : ''}</Meta>
    </>
  );
}

function KnowledgeBody({ item, q }) {
  const a = item.row;
  const heading = a.section?.heading ? `Section “${a.section.heading}”` : null;
  const flag = a.stale ? 'Stale' : (a.needsReview ? 'Needs review' : null);
  return (
    <>
      <Glyph icon={BookOpen} />
      <span className="min-w-0 flex-1">
        <Title>{highlightText(a.title, q)}</Title>
        {/* The flag sits outside the truncated snippet, so a narrow row never cuts it off. */}
        <span className="mt-0.5 flex min-w-0 items-baseline gap-1.5 text-[13px]">
          <span className="min-w-0 truncate text-muted-foreground">{dotted(join(heading, a.snippet || a.section?.text))}</span>
          {flag && <span data-testid="knowledge-flag" className="shrink-0 whitespace-nowrap font-medium text-amber-700 dark:text-amber-300">· {flag}</span>}
        </span>
      </span>
      <Meta>{Number.isFinite(Number(a.score)) ? `fit ${Math.round(Number(a.score) * 100)}%` : ''}</Meta>
    </>
  );
}

function PersonBody({ item, q }) {
  const p = item.row;
  if (item.kind === 'requester') {
    return (
      <>
        <span className="hidden shrink-0 sm:block"><PersonAvatar name={p.name || p.email} photoUrl={p.photoUrl || null} size="h-8 w-8" textSize="text-[11px]" /></span>
        <span className="min-w-0 flex-1">
          <Title>{highlightText(p.name || p.email, q)}</Title>
          <Sub>{dotted(join(p.email ? highlightText(p.email, q) : null, p.jobTitle, p.department, p.city))}</Sub>
        </span>
        <Meta>{p.ticketCount ? `${p.ticketCount} ticket${p.ticketCount === 1 ? '' : 's'} →` : '→'}</Meta>
      </>
    );
  }
  return (
    <>
      <span className="hidden shrink-0 sm:block"><PersonAvatar name={p.name} photoUrl={p.photoUrl || null} size="h-8 w-8" textSize="text-[11px]" /></span>
      <span className="min-w-0 flex-1">
        <Title>{highlightText(p.name, q)}</Title>
        <Sub>{item.plain ? `Tickets assigned to ${p.name}` : dotted(join(p.location, 'Agent page'))}</Sub>
      </span>
      <Meta>→</Meta>
    </>
  );
}

function TaskBody({ item, q }) {
  const task = item.row;
  const due = task.dueAt ? `due ${formatDay(task.dueAt)}` : null;
  return (
    <>
      <Glyph icon={CheckSquare} />
      <span className="min-w-0 flex-1">
        <Title>{highlightText(task.title, q)}</Title>
        <Sub>{dotted(join(task.status, due, task.assignedTechName, task.ticket?.subject))}</Sub>
      </span>
      <Meta>{task.ticket?.displayRef || ''}</Meta>
    </>
  );
}

function SimpleBody({ item, q }) {
  if (item.kind === 'department') {
    return (
      <>
        <Glyph icon={Building2} />
        <span className="min-w-0 flex-1">
          <Title>{highlightText(item.row.name, q)}</Title>
          <Sub>Tickets mentioning {item.row.name}</Sub>
        </span>
        <Meta>→</Meta>
      </>
    );
  }
  const p = item.row;
  return (
    <>
      <Glyph icon={p.icon || Compass} />
      <span className="min-w-0 flex-1">
        <Title>{highlightText(p.label, q)}</Title>
        <Sub>{p.group}</Sub>
      </span>
      <Meta>→</Meta>
    </>
  );
}

const BODIES = {
  ticket: TicketBody,
  similar: TicketBody,
  conversation: ConversationBody,
  knowledge: KnowledgeBody,
  requester: PersonBody,
  agent: PersonBody,
  task: TaskBody,
  department: SimpleBody,
  page: SimpleBody,
};

export default function SearchRow({ item, index, q, active = false, showWorkspace = false, onFocusRow }) {
  const Body = BODIES[item.kind] || SimpleBody;
  const ticketLike = item.kind === 'ticket' || item.kind === 'similar' || item.kind === 'conversation';
  const canPreview = ticketLike && !item.elsewhere && typeof item.preview === 'function';
  const ref = item.row?.displayRef || 'the ticket';
  return (
    <div className="group relative flex items-stretch border-t border-border/60 first:border-t-0">
      <a
        href={item.href}
        data-testid="search-row"
        data-row-index={index}
        data-active={active ? 'true' : 'false'}
        onClick={rowClick(item)}
        onFocus={() => onFocusRow?.(index)}
        title={canPreview ? 'Opens the ticket · Space or the eye button previews it · Ctrl-click for a new tab' : undefined}
        aria-keyshortcuts={canPreview ? 'Enter Space Shift+Enter' : undefined}
        className={`tp-focus-ring flex min-h-[44px] min-w-0 flex-1 flex-col gap-0.5 rounded-lg px-3 py-2.5 text-left no-underline sm:flex-row sm:items-start sm:gap-3 ${
          active ? 'bg-blue-50 shadow-[inset_3px_0_0_hsl(var(--primary))] dark:bg-blue-500/15' : 'hover:bg-muted/60'
        }`}
      >
        <Body item={item} q={q} showWorkspace={showWorkspace} />
      </a>
      {canPreview && (
        // QA 12-21: a click opens the full ticket at once; the preview is this
        // button (always shown on touch screens, on hover or focus elsewhere).
        <button
          type="button"
          data-testid="search-row-preview"
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); item.preview(); }}
          tabIndex={-1}
          aria-label={`Preview ${ref}`}
          title="Preview (Space)"
          className="tp-focus-ring flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg text-muted-foreground/75 hover:bg-muted/60 hover:text-primary sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 sm:[@media(hover:none)]:opacity-100"
        >
          <Eye className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
      {ticketLike && item.elsewhere && (
        <span className="hidden shrink-0 items-center px-2 text-muted-foreground/50 sm:flex" title="Opens in its own workspace" aria-hidden="true">
          <ExternalLink className="h-4 w-4" />
        </span>
      )}
    </div>
  );
}
