import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowUpRight,
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Clock,
  Copy,
  ExternalLink,
  Forward,
  Link2Off,
  ListChecks,
  MessageCircleQuestion,
  Moon,
  Sun,
  XCircle,
  CircleMinus,
} from 'lucide-react';
import { closeReasonLabel, closedByTicketClose, TICKET_CLOSED_TITLE, TICKET_CLOSED_LINE } from '../utils/approvalCloseReasons';
import { AmountChip, TierChip } from '../components/tickets/ApprovalHandoff';
import ApprovalComposer from '../components/tickets/ApprovalComposer';
import ApprovalThread from '../components/tickets/ApprovalThread';
import { ConditionsReview, conditionsWaitingOn, readConditions } from '../components/tickets/ApprovalConditions';
import { publicApprovalAPI } from '../services/api';
import { SafeHtml, formatDay, formatDayTime } from '../components/tickets/ticketUi';
import ApprovalRail from './publicApproval/ApprovalRail';
import { usePublicTheme } from './publicApproval/usePublicTheme';
import {
  STATUS_BADGE,
  absoluteApiImageSrcs,
  classifyLoadError,
  isOpenForDecision,
  isPastDate,
} from './publicApproval/approvalMeta';

/**
 * Public approval decision page (/approval/:token — magic link, no login).
 *
 * Token-driven surface: `bg-background` / `bg-card` / `text-foreground` …
 * theme under the page-local `.dark` stamp (usePublicTheme), so the approver
 * gets the same light/dark treatment as the app without touching the app's
 * own theme choice. Page-scoped CSS ("public approval page" block in
 * index.css) lets pasted quote tables keep their columns and scroll sideways.
 */

// The axios client's response interceptor (services/api.js) resolves with the
// JSON body itself; tolerate a raw axios response too so a test double or a
// future client change can't blank the page.
function unwrapBody(res) {
  if (res && typeof res === 'object' && res.data && typeof res.data === 'object' && !('approval' in res) && !('status' in res)) return res.data;
  return res;
}

const BRAND_MARK_CLASS = 'grid h-[30px] w-[30px] shrink-0 place-items-center rounded-[9px] bg-gradient-to-br from-primary to-violet-600 text-[12px] font-bold text-white shadow-subtle';

function TopBar({ workspaceName, theme, onToggleTheme }) {
  const dark = theme === 'dark';
  return (
    <header className="mb-[18px] flex items-center justify-between gap-3">
      <div className="flex items-center gap-2.5">
        <div className={BRAND_MARK_CLASS} aria-hidden="true">TP</div>
        <div className="leading-tight">
          <p className="text-[15px] font-semibold text-foreground">Ticket Pulse</p>
          <p className="text-xs text-muted-foreground">{workspaceName ? `${workspaceName} workspace` : 'Approval request'}</p>
        </div>
      </div>
      <button
        type="button"
        onClick={onToggleTheme}
        aria-pressed={dark}
        aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
        className="tp-focus-ring inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground"
      >
        {dark ? <Sun className="h-3.5 w-3.5" aria-hidden="true" /> : <Moon className="h-3.5 w-3.5" aria-hidden="true" />}
        {dark ? 'Light' : 'Dark'}
      </button>
    </header>
  );
}

function Shell({ workspaceName, theme, onToggleTheme, children, bottomPad = true }) {
  return (
    <div className="tp-approval-backdrop min-h-screen bg-background text-foreground">
      <div className={`mx-auto max-w-[1240px] px-5 pt-7 ${bottomPad ? 'pb-[220px] min-[800px]:pb-28' : 'pb-16'}`}>
        <TopBar workspaceName={workspaceName} theme={theme} onToggleTheme={onToggleTheme} />
        <main id="approval-main">{children}</main>
      </div>
    </div>
  );
}

const STATUS_ICON = {
  pending: Clock,
  info_requested: MessageCircleQuestion,
  approved: CheckCircle2,
  rejected: XCircle,
  cancelled: Ban,
  expired: Clock,
  escalated: ArrowUpRight,
  forwarded: Forward,
};

/** Header status badge: icon + label in a strong tint, top right of the card. */
function StatusBadge({ status, label = null }) {
  const meta = STATUS_BADGE[status] || STATUS_BADGE.pending;
  const Icon = STATUS_ICON[status] || Clock;
  return (
    <span
      data-testid="approval-status-badge"
      data-status={status}
      className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-[13px] font-bold uppercase tracking-[0.05em] ${meta.badge}`}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      {label || meta.label}
    </span>
  );
}

function SectionHeading({ children }) {
  return <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">{children}</h3>;
}

function LoadingCard() {
  return (
    <div className="tp-card overflow-hidden rounded-2xl shadow-soft" aria-busy="true" aria-label="Loading approval">
      <div className="border-b border-border px-6 py-5">
        <div className="flex gap-2"><span className="h-5 w-40 rounded-full bg-muted motion-on:animate-pulse" /><span className="h-5 w-36 rounded-full bg-muted motion-on:animate-pulse" /></div>
        <div className="mt-3 h-3 w-56 rounded bg-muted motion-on:animate-pulse" />
        <div className="mt-3 h-7 w-3/4 rounded bg-muted motion-on:animate-pulse" />
        <div className="mt-3 h-3 w-1/2 rounded bg-muted motion-on:animate-pulse" />
      </div>
      <div className="grid min-[800px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-3 px-6 py-5">
          <div className="h-28 rounded-xl bg-muted motion-on:animate-pulse" />
          <div className="h-3 w-full rounded bg-muted motion-on:animate-pulse" />
          <div className="h-3 w-11/12 rounded bg-muted motion-on:animate-pulse" />
          <div className="h-3 w-2/3 rounded bg-muted motion-on:animate-pulse" />
        </div>
        <div className="space-y-4 px-5 py-5">
          <div className="h-11 rounded-lg bg-muted motion-on:animate-pulse" />
          <div className="h-8 w-2/3 rounded-lg bg-muted motion-on:animate-pulse" />
          <div className="h-20 rounded-lg bg-muted motion-on:animate-pulse" />
        </div>
      </div>
    </div>
  );
}

function MessageCard({ icon: Icon, tone = 'muted', title, children }) {
  const toneClass = tone === 'danger'
    ? 'bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-200'
    : tone === 'warn'
      ? 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-200'
      : 'bg-muted text-muted-foreground';
  return (
    <div className="tp-card mx-auto max-w-lg rounded-2xl px-6 py-10 text-center shadow-soft motion-on:animate-fadeIn" role="status">
      <span className={`mx-auto mb-3 grid h-12 w-12 place-items-center rounded-full ${toneClass}`}>
        <Icon className="h-6 w-6" aria-hidden="true" />
      </span>
      <h1 className="text-lg font-bold text-foreground">{title}</h1>
      <div className="mt-2 text-sm text-muted-foreground">{children}</div>
    </div>
  );
}

/** Decided / cancelled / info-requested banner. `tabIndex=-1` so the page can move focus here after a submit. */
const DecisionBanner = ({ approval, decidedByYou, bannerRef, isDark }) => {
  const status = approval?.status;
  let tone = 'bg-muted text-foreground border-border';
  let disc = 'bg-secondary text-foreground';
  let Icon = Ban;
  let title = '';
  let body = null;
  const when = approval?.decidedAt ? formatDayTime(approval.decidedAt) : null;
  const decidedInApp = approval?.decidedVia === 'app' && !decidedByYou;

  if (status === 'approved' || status === 'rejected') {
    // Active ("You did not approve this") and passive ("Not approved by …") read differently.
    const verb = status === 'approved' ? 'approved' : 'did not approve';
    const passive = status === 'approved' ? 'Approved' : 'Not approved';
    tone = status === 'approved'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-100 dark:border-emerald-500/25'
      : 'bg-red-50 text-red-800 border-red-200 dark:bg-red-500/10 dark:text-red-100 dark:border-red-500/25';
    disc = status === 'approved'
      ? 'bg-emerald-200/70 text-emerald-800 dark:bg-emerald-500/25 dark:text-emerald-100'
      : 'bg-red-200/70 text-red-800 dark:bg-red-500/25 dark:text-red-100';
    Icon = status === 'approved' ? CheckCircle2 : XCircle;
    title = decidedInApp
      ? `${passive} by ${approval.approverName || 'another approver'}${when ? ` on ${when}` : ''} in the app`
      : `You ${verb} this${when ? ` on ${when}` : ''}`;
    const agreed = status === 'approved' && readConditions(approval.conditions);
    title = approval.conditionNote && status === 'approved' ? title.replace(/^You approved this/, agreed ? 'You approved this with the agreed conditions' : 'You approved this with a condition').replace(/^Approved by/, agreed ? 'Approved with conditions by' : 'Approved with a condition by') : title;
    body = (approval.decisionNoteHtml || approval.decisionNote || approval.conditionNote)
      ? (
        <div className="mt-2 space-y-2">
          {agreed ? (
            <div className="rounded-lg border border-border/60 bg-card/70 px-3 py-2.5 text-foreground"><ConditionsReview conditions={approval.conditions} variant="agreed" /></div>
          ) : approval.conditionNote && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100" data-testid="decision-condition">
              <span className="font-semibold">Condition:</span> {approval.conditionNoteHtml ? <SafeHtml html={approval.conditionNoteHtml} isDark={isDark} preferThemed /> : approval.conditionNote}
            </div>
          )}
          {(approval.decisionNoteHtml || approval.decisionNote) && (
            <div className="rounded-lg border border-border/60 bg-card/70 px-3 py-2 text-sm text-foreground/85">
              {approval.decisionNoteHtml ? <SafeHtml html={approval.decisionNoteHtml} isDark={isDark} preferThemed /> : <p className="whitespace-pre-wrap">{approval.decisionNote}</p>}
            </div>
          )}
        </div>
      )
      : <p className="mt-1 text-sm opacity-80">The requester, the agent and the other approvers have been notified — you can close this page.</p>;
  } else if (status === 'escalated' || status === 'forwarded') {
    // Approvals v2: this row was handed off (by you, or by another approver in the app).
    const last = [...(approval.escalationLog || [])].reverse()[0] || null;
    const forwarded = status === 'forwarded';
    tone = forwarded
      ? 'bg-blue-50 text-blue-900 border-blue-200 dark:bg-blue-500/10 dark:text-blue-100 dark:border-blue-500/25'
      : 'bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-500/10 dark:text-amber-50 dark:border-amber-500/25';
    disc = forwarded
      ? 'bg-blue-200/70 text-blue-900 dark:bg-blue-500/25 dark:text-blue-100'
      : 'bg-amber-200/70 text-amber-900 dark:bg-amber-500/25 dark:text-amber-100';
    Icon = forwarded ? Forward : (last?.kind === 'auto' ? CheckCircle2 : ArrowUpRight);
    const to = last?.toNames?.length ? last.toNames.join(', ') : (last?.toTierName || approval.nextTier?.name || 'the next approver');
    const tierWord = last?.toTierName || (last?.toTier ? `Tier ${last.toTier}` : null);
    if (last?.kind === 'auto') {
      title = decidedByYou || !last.byName
        ? `You approved this${when ? ` on ${when}` : ''} — over your ${last.fromTierName || approval.tierName || 'tier'} limit, so it moved on to ${to}${tierWord ? ` (${tierWord})` : ''}`
        : `Approved by ${last.byName}${when ? ` on ${when}` : ''} — over the limit, so it moved on to ${to}`;
      body = <p className="mt-1 text-sm opacity-80">Your approval is recorded on the ticket. {to} make{last?.toNames?.length === 1 ? 's' : ''} the final call — the requester has been told.</p>;
    } else if (forwarded) {
      title = decidedByYou || !last?.byName
        ? `You forwarded this to ${to}${when ? ` on ${when}` : ''}`
        : `Forwarded to ${to} by ${last.byName}${when ? ` on ${when}` : ''}`;
      body = <p className="mt-1 text-sm opacity-80">{to} {last?.toNames?.length === 1 ? 'is' : 'are'} now the final approver — nothing else is needed from you.</p>;
    } else {
      title = decidedByYou || !last?.byName
        ? `You escalated this to ${to}${tierWord ? ` (${tierWord})` : ''}${when ? ` on ${when}` : ''}`
        : `Escalated to ${to} by ${last.byName}${when ? ` on ${when}` : ''}`;
      body = <p className="mt-1 text-sm opacity-80">The decision is theirs now; your note went with the request. The requester has been told.</p>;
    }
  } else if (status === 'closed') {
    // 29 Oct 2026: closed without a decision — not a refusal; the ticket stays open.
    tone = 'bg-sky-50 text-sky-900 border-sky-200 dark:bg-sky-500/10 dark:text-sky-100 dark:border-sky-500/25';
    disc = 'bg-sky-200/70 text-sky-900 dark:bg-sky-500/25 dark:text-sky-100';
    Icon = CircleMinus;
    const reason = closeReasonLabel(approval.closeReason).toLowerCase();
    if (closedByTicketClose(approval)) {
      // 20 Nov 2026: nobody decided — the ticket was closed while it waited.
      title = `${TICKET_CLOSED_TITLE}: the ticket was closed`;
      body = <p className="mt-1 text-sm opacity-80" data-testid="approval-closed-by-ticket">{TICKET_CLOSED_LINE}, so this request is not needed any more. Nothing is needed from you.</p>;
    } else {
      title = decidedInApp
        ? `Closed by ${approval.approverName || 'another approver'}${when ? ` on ${when}` : ''}: ${reason}`
        : `You closed this approval${when ? ` on ${when}` : ''}: ${reason}`;
    }
    if (!closedByTicketClose(approval)) body = (
      <div className="mt-2 space-y-2">
        {(approval.decisionNoteHtml || approval.decisionNote) && (
          <div className="rounded-lg border border-border/60 bg-card/70 px-3 py-2 text-sm text-foreground/85">
            {approval.decisionNoteHtml ? <SafeHtml html={approval.decisionNoteHtml} isDark={isDark} preferThemed /> : <p className="whitespace-pre-wrap">{approval.decisionNote}</p>}
          </div>
        )}
        <p className="text-sm opacity-80">No decision was made. The ticket stays open and the agent has been told to carry on.</p>
      </div>
    );
  } else if (status === 'cancelled') {
    tone = 'bg-orange-50 text-orange-950 border-orange-200 dark:bg-orange-500/10 dark:text-orange-50 dark:border-orange-500/30';
    disc = 'bg-orange-200/70 text-orange-900 dark:bg-orange-500/25 dark:text-orange-100';
    if (approval.supersededBy?.name && (approval.supersededBy.decision === 'escalated' || approval.supersededBy.decision === 'forwarded')) {
      tone = 'bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-500/10 dark:text-amber-50 dark:border-amber-500/25';
      disc = 'bg-amber-200/70 text-amber-900 dark:bg-amber-500/25 dark:text-amber-100';
      Icon = approval.supersededBy.decision === 'forwarded' ? Forward : ArrowUpRight;
      title = `Superseded — ${approval.supersededBy.decision} by ${approval.supersededBy.name}${approval.supersededBy.decidedAt ? ` on ${formatDayTime(approval.supersededBy.decidedAt)}` : ''}`;
      body = <p className="mt-1 text-sm opacity-80">Another approver moved this request on, so nothing is needed from you.</p>;
    } else if (approval.supersededBy?.name) {
      tone = 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-100 dark:border-emerald-500/25';
      disc = 'bg-emerald-200/70 text-emerald-800 dark:bg-emerald-500/25 dark:text-emerald-100';
      Icon = CheckCircle2;
      title = `Superseded — approved by ${approval.supersededBy.name}${approval.supersededBy.decidedAt ? ` on ${formatDayTime(approval.supersededBy.decidedAt)}` : ''}`;
      body = <p className="mt-1 text-sm opacity-80">Another approver already decided this request, so nothing is needed from you.</p>;
    } else {
      title = 'This request was cancelled';
      body = <p className="mt-1 text-sm opacity-80">{approval.cancelledReason || 'The agent withdrew the request — nothing is needed from you.'}</p>;
    }
  } else if (status === 'info_requested' && conditionsWaitingOn(approval.conditions, status) === 'it') {
    // 26 Oct 2026: approved on conditions — the technician answers each one first.
    tone = 'bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-500/10 dark:text-amber-50 dark:border-amber-500/25';
    disc = 'bg-amber-200/70 text-amber-900 dark:bg-amber-500/25 dark:text-amber-100';
    Icon = ListChecks;
    const n = approval.conditions.items.length;
    title = `You approved on ${n === 1 ? 'a condition' : `${n} conditions`} — waiting for ${approval.requestedByName || 'the technician'} to answer`;
    body = (
      <div className="mt-2 space-y-2">
        <p className="text-sm opacity-80">It is not approved yet. {approval.requestedByName || 'The technician'} answers each condition and you get the answers by e-mail with a fresh link. You can still decide now.</p>
        <div className="rounded-lg border border-border/60 bg-card/70 px-3 py-2.5 text-foreground"><ConditionsReview conditions={approval.conditions} /></div>
      </div>
    );
  } else if (status === 'info_requested') {
    tone = 'bg-violet-50 text-violet-900 border-violet-200 dark:bg-violet-500/10 dark:text-violet-100 dark:border-violet-500/25';
    disc = 'bg-violet-200/70 text-violet-900 dark:bg-violet-500/25 dark:text-violet-100';
    Icon = MessageCircleQuestion;
    const last = [...(approval.clarificationLog || [])].reverse().find((q) => q?.askedAt) || (() => { const q = [...(approval.messages || [])].reverse().find((m) => m?.kind === 'question'); return q ? { askedAt: q.createdAt } : null; })();
    title = `You asked a question${last ? ` on ${formatDayTime(last.askedAt)}` : ''} — you can still decide now`;
    body = <p className="mt-1 text-sm opacity-80">They answer by replying to the e-mail, and the answer shows up in the conversation below.</p>;
  } else {
    return null;
  }

  return (
    <div
      ref={bannerRef}
      tabIndex={-1}
      className={`tp-focus-ring mb-5 flex items-start gap-3.5 rounded-xl border px-4 py-4 motion-on:animate-fadeIn ${tone}`}
    >
      <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${disc}`}>
        <Icon className="h-5 w-5" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-base font-bold leading-snug">{title}</p>
        {body}
      </div>
    </div>
  );
};

const COLLAPSED_MAX = 232; // ≈ 9 lines at 14px / 1.55 — a short pasted table fits without a clipped row

function TicketDescription({ ticket, isDark }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const bodyRef = useRef(null);
  const html = ticket?.descriptionHtml;
  const text = ticket?.descriptionText;

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    setOverflows(el.scrollHeight > COLLAPSED_MAX + 8);
  }, [html, text]);

  if (!html && !text) return null;
  const collapsed = overflows && !expanded;
  return (
    <section aria-labelledby="ticket-description-heading" className="mt-5">
      <SectionHeading><span id="ticket-description-heading">Ticket description</span></SectionHeading>
      <div className="relative">
        <div
          ref={bodyRef}
          id="ticket-description-body"
          className="tp-approval-desc overflow-hidden text-[14px] leading-[1.55] text-foreground/85"
          style={collapsed ? { maxHeight: COLLAPSED_MAX } : undefined}
        >
          {html
            ? <SafeHtml html={html} className="text-[14px] leading-[1.55]" isDark={isDark} preferThemed />
            : <p className="whitespace-pre-wrap">{text}</p>}
        </div>
        {collapsed && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-card to-transparent" />
        )}
      </div>
      {overflows && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-controls="ticket-description-body"
          className="tp-focus-ring mt-1.5 inline-flex items-center gap-1 rounded text-[13px] font-semibold text-primary hover:underline"
        >
          {expanded ? 'Show less' : 'Show full description'}
          <ChevronDown className={`h-3.5 w-3.5 ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}

function HeaderActions({ ticket, copied, onCopy }) {
  // Always the ticket itself: an approver who wants the detail has an account,
  // and the public status page shows far less than this page already does.
  const href = ticket?.appTicketUrl;
  const title = 'Opens the full ticket in Ticket Pulse — sign in if you are not already';
  return (
    <div className="flex flex-wrap items-center gap-2">
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          title={title}
          className="tp-focus-ring inline-flex items-center gap-2 rounded-[10px] border border-border bg-card px-3.5 py-2 text-[13px] font-semibold text-foreground hover:bg-muted"
        >
          <ExternalLink className="h-4 w-4" aria-hidden="true" />
          View ticket
        </a>
      )}
      {ticket?.displayRef && (
        <button
          type="button"
          onClick={onCopy}
          className="tp-focus-ring inline-flex items-center gap-2 rounded-[10px] border border-border bg-card px-3.5 py-2 text-[13px] font-semibold text-foreground hover:bg-muted"
        >
          {copied ? <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-300" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy ref'}
        </button>
      )}
    </div>
  );
}

// The e-mail's buttons carry the approver's choice: ?intent=approve|reject|ask.
// It only pre-picks the tab — nothing is decided until they confirm on the page.
const INTENT_TAB = { approve: 'approved', reject: 'rejected', ask: 'question' };

export default function PublicApprovalDecision() {
  const { token } = useParams();
  const [searchParams] = useSearchParams();
  const intentTab = INTENT_TAB[String(searchParams.get('intent') || '').toLowerCase()] || null;
  const composerRef = useRef(null);
  const scrolledToIntentRef = useRef(false);
  const { theme, isDark, toggle } = usePublicTheme();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [decidedByYou, setDecidedByYou] = useState(false);
  const [copied, setCopied] = useState(false);
  const bannerRef = useRef(null);
  const focusBannerRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    publicApprovalAPI.get(token)
      .then((res) => { if (!cancelled) { setData(unwrapBody(res)); setLoadError(null); } })
      .catch((err) => { if (!cancelled) setLoadError(classifyLoadError(err)); })
      .finally(() => { if (!cancelled) setIsLoading(false); });
    return () => { cancelled = true; };
  }, [token]);

  // Arriving from an e-mail button: bring the composer (with that choice picked) into view, once.
  useEffect(() => {
    if (!intentTab || scrolledToIntentRef.current || !composerRef.current) return;
    scrolledToIntentRef.current = true;
    composerRef.current.scrollIntoView({ block: 'center' });
  });

  // After a submit, the decided banner takes focus so screen readers land on the result.
  useEffect(() => {
    if (focusBannerRef.current && bannerRef.current) {
      focusBannerRef.current = false;
      bannerRef.current.focus({ preventScroll: false });
    }
  });

  const onDecide = useCallback(async (decision, note, noteHtml, extra = {}) => {
    const conditionNote = extra?.conditionNote || null;
    let response;
    try {
      response = await publicApprovalAPI.decide(token, decision, note, noteHtml, { conditionNote, conditionNoteHtml: extra?.conditionNoteHtml || null, ...(Array.isArray(extra?.conditions) ? { conditions: extra.conditions } : {}), notifyRequester: extra?.notifyRequester === true, ...(extra?.closeReason ? { closeReason: extra.closeReason } : {}) });
    } catch (err) {
      // 20 Nov 2026: the ticket closed while the page was open, so the
      // approval ended as not needed and nothing was recorded. Show that.
      const code = err?.code || err?.response?.data?.code;
      if (code === 'approval_closed_by_ticket') {
        const fresh = unwrapBody(await publicApprovalAPI.get(token).catch(() => null));
        if (fresh?.approval) { focusBannerRef.current = true; setData(fresh); return; }
      }
      throw err;
    }
    const body = unwrapBody(response) || {};
    focusBannerRef.current = true;
    setDecidedByYou(true);
    setData((prev) => {
      if (!prev) return prev;
      const now = body.decidedAt || new Date().toISOString();
      const status = body.status || decision;
      // Approvals v2: an over-limit approval comes back as 'escalated' (auto).
      const autoEntry = status === 'escalated' && decision === 'approved' ? {
        kind: 'auto', fromTier: prev.approval.tier || 1, toTier: (prev.approval.tier || 1) + 1,
        fromTierName: prev.approval.tierName || null, toTierName: prev.approval.nextTier?.name || null,
        byName: null, toNames: prev.approval.nextTier?.approverNames || [], note, at: now,
      } : null;
      return {
        ...prev,
        approval: {
          ...prev.approval,
          status,
          decidedAt: now,
          decidedVia: 'link',
          closeReason: body.closeReason || extra?.closeReason || null,
          decisionNote: status === 'info_requested' ? null : note,
          decisionNoteHtml: status === 'info_requested' ? null : noteHtml,
          conditionNote: body.conditionNote !== undefined ? body.conditionNote : conditionNote,
          conditionNoteHtml: extra?.conditionNoteHtml || null,
          conditions: body.conditions !== undefined ? body.conditions : prev.approval.conditions,
          approverName: body.approverName || prev.approval.approverName,
          escalationLog: autoEntry ? [...(prev.approval.escalationLog || []), autoEntry] : prev.approval.escalationLog,
        },
        approvers: (prev.approvers || []).map((a) => (a.isYou ? { ...a, status, decidedAt: now } : a)),
      };
    });
  }, [token]);

  // Approvals v3: a question / note with an audience. The page keeps the
  // request open — the approver can still decide — and the new message joins
  // the conversation; a question to the requester flips the status.
  const onAsk = useCallback(async (payload) => {
    const body = unwrapBody(await publicApprovalAPI.postMessage(token, payload)) || {};
    const message = body.message || body;
    setData((prev) => {
      if (!prev) return prev;
      const msg = message && message.kind ? message : {
        id: `local-${Date.now()}`, kind: payload.kind || 'question', audience: payload.mode === 'internal' ? 'internal' : 'requester',
        author: { email: prev.approval.approverEmail, name: prev.approval.approverName, role: 'approver' },
        bodyText: payload.bodyText, bodyHtml: payload.bodyHtml || null, to: payload.to || [], cc: payload.cc || [], createdAt: new Date().toISOString(),
      };
      const toRequester = (msg.audience || 'requester') === 'requester';
      return {
        ...prev,
        approval: {
          ...prev.approval,
          status: toRequester && prev.approval.status === 'pending' ? 'info_requested' : prev.approval.status,
          messages: [...(prev.approval.messages || []), msg],
        },
      };
    });
  }, [token]);

  // Approvals v2: escalate / forward from the link. The page re-renders as a
  // handed-off row; the new approvers get their own links by e-mail.
  const onHandoff = useCallback(async ({ mode, note, toEmail }) => {
    const body = unwrapBody(await publicApprovalAPI.handoff(token, { mode, note, toEmail })) || {};
    focusBannerRef.current = true;
    setDecidedByYou(true);
    setData((prev) => {
      if (!prev) return prev;
      const now = body.decidedAt || new Date().toISOString();
      const status = body.status || (mode === 'forward' ? 'forwarded' : 'escalated');
      const target = (prev.forwardCandidates || []).find((p) => p.email === toEmail);
      const entry = mode === 'forward'
        ? { kind: 'forwarded', fromTier: prev.approval.tier || 1, toTier: prev.approval.tier || 1, byName: null, toNames: [target?.name || toEmail], note, at: now }
        : { kind: 'escalated', fromTier: prev.approval.tier || 1, toTier: (prev.approval.tier || 1) + 1, fromTierName: prev.approval.tierName || null, toTierName: prev.approval.nextTier?.name || null, byName: null, toNames: prev.approval.nextTier?.approverNames || [], note, at: now };
      return {
        ...prev,
        approval: { ...prev.approval, status, decidedAt: now, decidedVia: 'link', escalationLog: [...(prev.approval.escalationLog || []), entry] },
        approvers: (prev.approvers || []).map((a) => (a.isYou ? { ...a, status, decidedAt: now } : a)),
      };
    });
  }, [token]);

  const onCopy = useCallback(async () => {
    const ref = data?.ticket?.displayRef;
    if (!ref) return;
    try {
      await navigator.clipboard.writeText(ref);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard blocked — nothing to show */
    }
  }, [data]);

  const approval = data?.approval;
  const ticket = data?.ticket;
  const workspaceName = ticket?.workspace?.name || null;

  if (isLoading) {
    return (
      <Shell workspaceName={null} theme={theme} onToggleTheme={toggle} bottomPad={false}>
        <LoadingCard />
      </Shell>
    );
  }

  if (loadError || !approval || !ticket) {
    const kind = loadError?.kind || 'error';
    const agent = loadError?.requestedByName;
    return (
      <Shell workspaceName={null} theme={theme} onToggleTheme={toggle} bottomPad={false}>
        {kind === 'expired' ? (
          <MessageCard icon={Clock} tone="warn" title="This approval link has expired">
            <p>Approval links stop working after their expiry date to keep requests safe.</p>
            <p className="mt-1">Ask {agent ? <span className="font-semibold text-foreground">{agent}</span> : 'the agent who sent it'} for a new link — nothing you did was lost.</p>
          </MessageCard>
        ) : kind === 'invalid' ? (
          <MessageCard icon={Link2Off} title="This approval link isn't valid">
            <p>The link may have been trimmed by your mail client, or the request no longer exists.</p>
            <p className="mt-1">Open the link from the original email again, or ask the agent who sent it for a fresh one.</p>
          </MessageCard>
        ) : (
          <MessageCard icon={CircleAlert} tone="danger" title="We couldn't load this approval">
            <p>{loadError?.message || 'Something went wrong on our side.'}</p>
            <button type="button" onClick={() => window.location.reload()} className="tp-focus-ring mt-3 rounded-[10px] border border-border bg-card px-3.5 py-2 text-[13px] font-semibold text-foreground hover:bg-muted">
              Try again
            </button>
          </MessageCard>
        )}
      </Shell>
    );
  }

  const expired = approval.status === 'expired' || (isOpenForDecision(approval.status) && isPastDate(approval.expiresAt));
  if (expired) {
    return (
      <Shell workspaceName={workspaceName} theme={theme} onToggleTheme={toggle} bottomPad={false}>
        <MessageCard icon={Clock} tone="warn" title="This approval link has expired">
          <p>It expired {formatDay(approval.expiresAt)}. Ask <span className="font-semibold text-foreground">{approval.requestedByName || 'the agent who sent it'}</span> for a new link.</p>
        </MessageCard>
      </Shell>
    );
  }

  const open = isOpenForDecision(approval.status);
  const requester = ticket.requester || {};
  // A laptop's owner, when HR or a colleague filed the ticket for them.
  const forPerson = approval.requestedFor || requester;
  const requesterMeta = [forPerson.title, forPerson.location].filter(Boolean).join(', ');

  return (
    <Shell workspaceName={workspaceName} theme={theme} onToggleTheme={toggle} bottomPad={false}>
      {/* Layout B (mail client): the conversation on the left with the composer
          under it, the facts in the rail on the right. */}
      <article className={`tp-card rounded-2xl border-t-4 shadow-soft motion-on:animate-fadeIn ${(STATUS_BADGE[approval.status] || STATUS_BADGE.pending).stripe}`} aria-labelledby="approval-subject">
        <header className="grid items-start gap-4 border-b border-border px-5 py-5 min-[800px]:grid-cols-[minmax(0,1fr)_auto] min-[800px]:grid-rows-[auto_auto] min-[800px]:px-[26px]">
          {/* One badge, placed top-right on wide screens and first on a phone. */}
          <div className="min-[800px]:col-start-2 min-[800px]:row-start-1 min-[800px]:justify-self-end">
            <StatusBadge status={approval.status} label={closedByTicketClose(approval) ? TICKET_CLOSED_TITLE : null} />
          </div>
          <div className="min-w-0 min-[800px]:col-start-1 min-[800px]:row-start-1 min-[800px]:row-span-2">
            <div className="mb-2.5 flex flex-wrap items-center gap-2">
              {approval.category?.name && (
                <span
                  title={approval.category.description || undefined}
                  className="rounded-full bg-blue-50 px-2.5 py-[3px] text-[11px] font-bold uppercase tracking-[0.04em] text-blue-700 dark:bg-blue-500/15 dark:text-blue-200"
                >
                  {approval.category.name}
                </span>
              )}
              <TierChip tier={approval.tier} tierName={approval.tierName} tierCount={approval.tierCount} />
              <AmountChip amount={approval.amount} currency={approval.amountCurrency} />
              {approval.isFinal && <span className="rounded-full border border-border bg-muted/70 px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground" title="Forwarded to you as the final approver">Final approver</span>}
            </div>
            <p className="font-mono text-[13px] text-muted-foreground">
              {ticket.displayRef}
              {ticket.createdAt ? ` · created ${formatDay(ticket.createdAt)}` : ''}
              {ticket.dueBy ? ` · due ${formatDay(ticket.dueBy)}` : ''}
            </p>
            <h1 id="approval-subject" className="mb-1.5 mt-1 text-2xl font-bold leading-tight tracking-[-0.01em] text-foreground">
              {ticket.subject || '(no subject)'}
            </h1>
            {(() => {
              // Every device the request holds in Assetron (up to 5 since 29 Sep 2026).
              const held = (Array.isArray(approval.laptops) ? approval.laptops : (approval.laptop ? [approval.laptop] : [])).filter((h) => h?.asset);
              if (!held.length) return null;
              return (
                <div className="my-2 space-y-1.5" data-testid="public-approval-laptop">
                  {held.map((h, i) => (
                    <div key={h.reservationId || i} className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
                      <p className="text-foreground">
                        {held.length > 1 && <span className="mr-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Device {i + 1}</span>}
                        <span className="font-semibold">{[h.asset.make, h.asset.model].filter(Boolean).join(' ') || 'Device'}</span>
                        {h.asset.assetTag || h.asset.serialNumber ? <span className="text-muted-foreground"> · {h.asset.assetTag || `S/N ${h.asset.serialNumber}`}</span> : null}
                        <span className="text-muted-foreground"> — held in Assetron, assigned to </span>
                        <span className="font-semibold">{h.recipient?.name || h.recipient?.email}</span>
                        <span className="text-muted-foreground"> if you approve</span>
                      </p>
                      <p className="text-xs text-muted-foreground">{[h.asset.cpu, h.asset.ram, h.asset.storage, h.asset.screenSize].filter(Boolean).join(' · ')}</p>
                    </div>
                  ))}
                </div>
              );
            })()}
            <p className="text-[13px] text-muted-foreground">
              Requested for <span className="font-semibold text-foreground">{forPerson.name || 'unknown requester'}</span>
              {requesterMeta ? ` · ${requesterMeta}` : ''}
              {approval.requestedFor?.through ? ` · requested through ${approval.requestedFor.through}` : ''}
              {' · sent to you by '}
              <span className="font-semibold text-foreground">{approval.requestedByName || approval.requestedByEmail || 'an agent'}</span>
              {approval.createdAt ? ` on ${formatDayTime(approval.createdAt)}` : ''}
            </p>
          </div>
          <div className="min-[800px]:col-start-2 min-[800px]:row-start-2 min-[800px]:justify-self-end">
            <HeaderActions ticket={ticket} copied={copied} onCopy={onCopy} />
          </div>
        </header>

        <div className="grid min-[800px]:grid-cols-[minmax(0,1fr)_320px]">
          <section
            aria-label="Approval request"
            className="min-w-0 border-b border-border px-5 py-5 min-[800px]:border-b-0 min-[800px]:border-r min-[800px]:px-[26px]"
          >
            <div aria-live="polite" aria-atomic="true">
              <DecisionBanner approval={approval} decidedByYou={decidedByYou} bannerRef={bannerRef} isDark={isDark} />
            </div>
            <ApprovalThread
              approval={approval.requestNoteHtml ? { ...approval, requestNoteHtml: absoluteApiImageSrcs(approval.requestNoteHtml) } : approval}
              messages={approval.messages || []}
              people={approval.participants ? [approval.participants.requester, approval.participants.agent, ...(approval.participants.approvers || [])].filter(Boolean) : []}
              viewerEmail={approval.approverEmail}
              viewerRole="approver"
              isDark={isDark}
              title="Conversation"
            />
            <TicketDescription ticket={ticket} isDark={isDark} />
            {open && (
              <div ref={composerRef}>
                <ApprovalComposer
                  approval={{ ...approval, ticketRef: ticket.displayRef, requesterName: requester.name || null }}
                  participants={approval.participants || null}
                  selfEmail={approval.approverEmail}
                  signatureHtml={approval.signaturePreview || null}
                  onDecide={onDecide}
                  onAsk={onAsk}
                  onHandoff={onHandoff}
                  forwardCandidates={data.forwardCandidates || []}
                  initialTab={intentTab}
                />
              </div>
            )}
          </section>
          <ApprovalRail approval={approval} ticket={ticket} approvers={data.approvers} />
        </div>
      </article>
    </Shell>
  );
}
