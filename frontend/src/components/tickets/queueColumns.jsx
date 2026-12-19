import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ArrowRightLeft, ChevronDown, ChevronRight, Columns3, CornerUpRight, GripVertical, Loader2, MoveHorizontal, Repeat, RotateCcw, Sparkles } from 'lucide-react';
import AssigneePicker from './AssigneePicker';
import { handedOverOf } from '../../utils/handOver';
import { fullRunHref } from '../../utils/aiRunLink';
import StatusPicker from './StatusPicker';
import {
  AgentFirstName, PersonAvatar, PriorityDot, QueueStatePill, SlaChip, StatusPill, UnassignedBadge,
  PRIORITY_LABELS, QUEUE_STATE_NOTE, QUEUE_STATE_STYLES,
  dueIn, formatDayTime, ticketCategoryLabels, ticketSourceLabel, timeAgo, timeAgoShort,
} from './ticketUi';
import { baseStatusOf, statusToneFromDefs } from './statusDefs';
import { ParkedMark } from './ParkControls';
import { ticketsAPI } from '../../services/api';
import { useRequesterPhoto } from '../../hooks/useRequesterPhoto';
import { cityOf, departmentOf, ticketRequesterPlace } from '../../utils/requesterDepartment';

/**
 * Queue column registry (Mega 08-23 Phase QC) — the single source of truth for
 * the tickets-list columns: labels, defaults, sortability, xl grid tracks and
 * the cell renderers (lifted from Tickets.jsx's old inline cell consts).
 *
 * Scope contract (QC3): user-chosen columns apply at xl+ ONLY. Below xl the
 * queue keeps its fixed "essentials" projection (subject + category/assignee/
 * status/due — the old md templates, hardcoded in Tickets.jsx) and the mobile
 * cards are untouched. Board mode has no columns, so the customizer hides.
 *
 * Renderer contract: render(ticket, ctx) returns the FULL cell element. ctx is
 * built once per row by Tickets.jsx and carries:
 *   cell(key)        base className: CELL + responsive visibility + xl placement
 *   cellStyle(key)   style carrying the computed `--tp-q-col` track index
 *   cellPad          layout bits
 *   technicians, statusDefs, groupNames, slaCalendarAware   workspace meta
 *   canReview, canSeeAi                                     role bits
 *   fx, aiLive, aiProgress, isEditable, fsRowEditable,
 *   removedLike, resolvedLike, ticketHref, linkState        row bits
 *   priorityColumnOn   the Priority column is in the user's set (Phase QX) —
 *                      Tickets.jsx hides the subject-line dot at xl when so
 *   refreshAfterEdit, showToast, setAiTicket, fsAssign,
 *   fsStatusChange, onManualAssigned, onOpenFull            handlers
 */

// No vertical grid lines (modern list feel) — horizontal row dividers only.
// px-2 below xl: the tablet band's narrower tracks need the padding back as
// content width (px-3 alone truncated "Open" → "Op…" in the status column).
export const CELL = 'px-2 qx:px-3 self-stretch flex items-center min-w-0';

// Row anchors (QA 08-07 #7): plain left-click keeps the in-app peek/navigate
// behavior, but any modified click (Ctrl/Cmd new tab, Shift new window, Alt
// download, middle-click) must fall through to NATIVE anchor semantics — do
// not preventDefault those. Right-click needs no handler at all: real <a href>
// gives the context menu its "Open in new tab" for free.
export const isModifiedClick = (e) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1;

/**
 * "Handled in FreshService" marker: the assignment was made in FS, not by our
 * AI. Either the AI auto-assigned someone and a human reassigned it in FS
 * (kind='reassigned'), or the ticket was already taken in FS before the AI run
 * could act (kind='handled_in_fs'). The row shows the real current assignee;
 * this amber chip flags the FS handoff and links to the assignment-history
 * detail.
 */
export function BypassBadge({ bypass, ticketId = null, isAdmin = false, visibility = null }) {
  // QA 12-08 #5: the same rule as the AI runs card — admins open Assignment
  // Review, others the read-only run on the ticket, nobody a dead link.
  const href = fullRunHref({ id: bypass.runId }, { ticketId, isAdmin, visibility });
  let title;
  if (bypass.kind === 'reassigned') {
    const bits = [];
    if (bypass.aiTechName) bits.push(`AI assigned ${bypass.aiTechName}`);
    if (bypass.byActorName) bits.push(`reassigned by ${bypass.byActorName}`);
    title = `Handled in FreshService — ${bits.join('; ') || 'reassigned in FreshService'}. Click for assignment history.`;
  } else {
    const who = bypass.byActorName
      ? (bypass.selfPicked ? `self-assigned by ${bypass.byActorName}` : `assigned by ${bypass.byActorName}`)
      : 'assigned in FreshService';
    const aiNote = bypass.aiTechName ? ` (AI would have picked ${bypass.aiTechName})` : '';
    title = `Handled in FreshService — ${who} before AI could act${aiNote}. Click for assignment history.`;
  }
  const badgeClass = 'flex-shrink-0 inline-flex items-center h-5 w-5 rounded-md bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-amber-600 dark:text-amber-300';
  if (!href) {
    const plain = title.replace(/ Click for assignment history\.$/, '');
    return (
      <span title={plain} aria-label={plain} className={badgeClass} data-testid="bypass-badge">
        <CornerUpRight className="w-3 h-3 m-auto" aria-hidden="true" />
      </span>
    );
  }
  return (
    <Link
      to={href}
      onClick={(e) => e.stopPropagation()}
      title={title}
      aria-label={title}
      data-testid="bypass-badge"
      className={`tp-focus-ring ${badgeClass} hover:bg-amber-100 dark:hover:bg-amber-500/20 transition-colors`}
    >
      <CornerUpRight className="w-3 h-3 m-auto" aria-hidden="true" />
    </Link>
  );
}

// Live pipeline progress → human stage label for the "AI choosing…" chip.
// Tool names arrive over SSE per analysis turn; buckets are coarse on purpose
// (the run is agentic, so exact step totals don't exist ahead of time).
const AI_STAGE_LABELS = [
  [/submit_recommendation/, 'making the call'],
  [/find_matching_agents|competenc/, 'matching skills'],
  [/availability|workload|history|risk_signals|routing|site_context|ad_profile/, 'weighing the team'],
  [/similar|search/, 'checking similar tickets'],
  [/ticket_details|categories|requester|thread|conversation/, 'reading the ticket'],
];
function aiProgressLabel(progress) {
  if (!progress?.step) return null;
  const stage = AI_STAGE_LABELS.find(([re]) => re.test(progress.tool || ''))?.[1] || 'analyzing';
  return `${stage} · step ${progress.step}`;
}

// ------------------------------------------------------------ cell renderers

// Requester (QA 08-07 #6): name on the primary line, Entra office/city as the
// quiet second line when present — mirrors the category cell's shape.
// Requester photo from the directory by e-mail (16 Sep 2026) — one cached
// request per address for the session (hooks/useRequesterPhoto), so a page of
// 25 rows costs a handful of calls and the second page none for repeats.
function RequesterCellAvatar({ name, email, size, textSize }) {
  const photo = useRequesterPhoto(email);
  return <PersonAvatar name={name || email} photoUrl={photo || null} size={size} textSize={textSize} />;
}

function renderRequester(ticket, ctx) {
  const office = ticket.requester?.entraOfficeLocation || ticket.requester?.entraCity || null;
  return (
    <span
      className={`${ctx.cell('requester')} ${ctx.cellPad} gap-2 justify-start`}
      style={ctx.cellStyle('requester')}
      title={[ticket.requester?.name, office].filter(Boolean).join(' · ') || undefined}
    >
      <span className="flex-shrink-0">
        <RequesterCellAvatar name={ticket.requester?.name} email={ticket.requester?.email} size="h-7 w-7" textSize="text-[10px]" />
      </span>
      <span className="flex flex-col min-w-0 flex-1 justify-center gap-0.5">
        <span className="block w-full text-xs font-medium text-foreground/85 truncate">
          {ticket.requester?.name || 'Unknown requester'}
        </span>
        {office && (
          <span className="block w-full text-[10px] text-muted-foreground/75 truncate">{office}</span>
        )}
      </span>
    </span>
  );
}

// Category, leaf-first: the SUBCATEGORY is the most specific (= most useful)
// piece, so it gets the primary line; parent under it.
function renderCategory(ticket, ctx) {
  const { category: catLabel, subcategory: subLabel } = ticketCategoryLabels(ticket);
  return (
    <span
      className={`${ctx.cell('category')} ${ctx.cellPad} flex-col !items-start justify-center gap-0.5`}
      style={ctx.cellStyle('category')}
      title={[catLabel, subLabel].filter(Boolean).join(' / ') || undefined}
    >
      {subLabel ? (
        <>
          <span className="block w-full text-xs font-medium text-foreground/85 truncate">{subLabel}</span>
          {catLabel && <span className="block w-full text-[10px] text-muted-foreground/75 truncate">in {catLabel}</span>}
        </>
      ) : (
        <span className="block w-full text-xs text-muted-foreground truncate">{catLabel || '—'}</span>
      )}
    </span>
  );
}

function renderAssignee(ticket, ctx) {
  const {
    aiLive, canReview, canSeeAi, fx, isEditable, fsRowEditable, resolvedLike, technicians,
  } = ctx;
  // Shared body of the dashed "Suggested · NN%" capsule — rendered as a BUTTON
  // for reviewers (opens the AI modal) and as a read-only SPAN for everyone
  // else (QA 08-19 #2 read/act split).
  const suggestedPct = typeof ticket.ai?.score === 'number' ? Math.round(ticket.ai.score * 100) : null;
  const suggestedChipBody = ticket.ai?.state === 'suggested' ? (
    <>
      <span className="relative flex-shrink-0">
        <PersonAvatar name={ticket.ai.techName} photoUrl={technicians.find((t) => t.id === ticket.ai.techId)?.photoUrl} size="h-6 w-6" textSize="text-[9px]" />
        <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full bg-violet-600 ring-2 ring-card inline-flex items-center justify-center" aria-hidden="true">
          <Sparkles className="w-[7px] h-[7px] text-white" />
        </span>
      </span>
      <span className="flex flex-col min-w-0 flex-1 leading-tight">
        <span className="text-[9px] font-bold uppercase tracking-wider text-violet-600 dark:text-violet-300">
          Suggested{suggestedPct !== null ? ` · ${suggestedPct}%` : ''}
        </span>
        {ticket.ai.techName
          ? <AgentFirstName name={ticket.ai.techName} className="text-xs font-semibold text-foreground" />
          : <span className="truncate text-xs font-semibold text-foreground">AI pick</span>}
      </span>
      {ticket.ai.count > 1 && (
        <span className="text-[9px] font-medium text-violet-400 flex-shrink-0">+{ticket.ai.count - 1}</span>
      )}
    </>
  ) : null;
  const viewerSuggestedTitle = `AI suggests ${ticket.ai?.techName || 'a technician'}${suggestedPct !== null ? ` — ${suggestedPct}% match` : ''} — waiting on a reviewer's approval`;
  // Viewer/agent + unassigned + pending suggestion: show the same capsule
  // reviewers get, read-only. (The decision belongs to a reviewer; manual
  // assignment stays available in the peek drawer / detail / mobile sheet.)
  const viewerSuggested = canSeeAi && !canReview
    && !ticket.assignedTechId && ticket.ai?.state === 'suggested';

  if (isEditable || fsRowEditable) {
    return (
      <span
        className={`${ctx.cell('assignee')} py-1 gap-1 relative ${fx === 'aiDone' ? 'tp-assign-pop' : ''}`}
        style={ctx.cellStyle('assignee')}
      >
        {viewerSuggested ? (
          /* Read-only Suggested capsule (span, not button): non-reviewers see
             the pick but can't approve/dismiss — those endpoints would 403. */
          <span
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            title={viewerSuggestedTitle}
            className="flex items-center gap-2 min-w-0 w-full pl-1 pr-2 py-1 rounded-full border border-dashed border-violet-300 dark:border-violet-500/40 bg-violet-50/60 dark:bg-violet-500/10"
          >
            {suggestedChipBody}
          </span>
        ) : (
          <AssigneePicker
            handedOver={handedOverOf(ticket)}
            ticketId={ticket.id}
            value={ticket.assignedTechId}
            currentTech={ticket.assignedTech}
            technicians={technicians}
            ticketOrigin={ticket.origin}
            assignFn={fsRowEditable ? ((techId, extra) => ctx.fsAssign(ticket, techId, extra)) : undefined}
            familyParent={ticket.familyParent || null}
            onAssigned={(techId) => ctx.onManualAssigned(ticket.id, techId)}
            onOverride={ctx.onOverride}
            categoryLabel={(() => { const c = ticketCategoryLabels(ticket); return [c.category, c.subcategory].filter(Boolean).join(' / ') || null; })()}
            size="sm"
            align="right"
            showAi={canReview}
            aiSuggestion={canReview ? (ticket.ai || (aiLive ? { state: 'analyzing' } : null)) : null}
            onAiAssign={canReview ? () => ctx.setAiTicket(ticket) : null}
            attention={Boolean(ctx.focus)}
            handOverTeams={typeof ctx.handOverTeamsFor === 'function' ? ctx.handOverTeamsFor(ticket) : []}
            onHandOver={typeof ctx.onHandOver === 'function' ? (team) => ctx.onHandOver(ticket, team) : null}
            hideOtherTeams={typeof ctx.hideOtherTeams === 'boolean' ? ctx.hideOtherTeams : null}
          />
        )}
        {/* Provenance badge AFTER the picker so avatars/names align vertically
            across rows (QA 08-03). */}
        {ticket.aiBypass && <BypassBadge bypass={ticket.aiBypass} ticketId={ticket.id} isAdmin={ctx.isAdmin === true} visibility={ctx.aiVisibility || null} />}
      </span>
    );
  }
  return (
    <span
      className={`${ctx.cell('assignee')} py-1 gap-1.5 relative ${fx === 'aiDone' ? 'tp-assign-pop' : ''}`}
      style={ctx.cellStyle('assignee')}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {aiLive && !ticket.assignedTech ? (
        canReview ? (
          <button
            onClick={() => ctx.setAiTicket(ticket)}
            title="AI is choosing the best person for this ticket — click to watch live. A manual assignment overrides the pick; category & priority detection still finish."
            className="tp-focus-ring tp-ai-think flex items-center gap-2 min-w-0 w-full pl-1 pr-2 py-1 rounded-full text-left"
          >
            <span className="h-6 w-6 rounded-full bg-violet-100 dark:bg-violet-500/20 inline-flex items-center justify-center flex-shrink-0">
              <Sparkles className="w-3 h-3 text-violet-600 dark:text-violet-300 tp-ai-twinkle" aria-hidden="true" />
            </span>
            <span className="flex flex-col min-w-0 leading-tight">
              <span className="text-[9px] font-bold uppercase tracking-wider text-violet-600 dark:text-violet-300">AI choosing…</span>
              <span className="text-xs italic text-muted-foreground/75 truncate">{aiProgressLabel(ctx.aiProgress) || 'best person for this'}</span>
            </span>
          </button>
        ) : (
          <span
            title={ctx.showAiStages === false ? 'AI is working on this ticket' : 'AI is choosing the best person for this ticket'}
            className="tp-ai-think flex items-center gap-2 min-w-0 w-full pl-1 pr-2 py-1 rounded-full"
            data-testid="ai-live-chip"
          >
            <span className="h-6 w-6 rounded-full bg-violet-100 dark:bg-violet-500/20 inline-flex items-center justify-center flex-shrink-0">
              <Sparkles className="w-3 h-3 text-violet-600 dark:text-violet-300 tp-ai-twinkle" aria-hidden="true" />
            </span>
            {/* QA 12-08 #5: below the stages level, a neutral line — no stage label. */}
            {ctx.showAiStages === false ? (
              <span className="text-xs italic text-muted-foreground truncate">AI working…</span>
            ) : (
              <span className="flex flex-col min-w-0 leading-tight">
                <span className="text-[9px] font-bold uppercase tracking-wider text-violet-600 dark:text-violet-300">AI choosing…</span>
                <span className="text-xs italic text-muted-foreground/75 truncate">{aiProgressLabel(ctx.aiProgress) || 'best person for this'}</span>
              </span>
            )}
          </span>
        )
      ) : canSeeAi && ticket.ai?.state === 'suggested' && !ticket.assignedTech ? (
        canReview ? (
          <button
            onClick={() => ctx.setAiTicket(ticket)}
            title={`AI suggests ${ticket.ai.techName || 'a technician'}${suggestedPct !== null ? ` — ${suggestedPct}% match` : ''}${ticket.ai.count > 1 ? ` (+${ticket.ai.count - 1} more candidate${ticket.ai.count - 1 === 1 ? '' : 's'})` : ''} · awaiting your approval`}
            className="tp-focus-ring group flex items-center gap-2 min-w-0 w-full pl-1 pr-2 py-1 rounded-full border border-dashed border-violet-300 dark:border-violet-500/40 bg-violet-50/60 dark:bg-violet-500/10 hover:bg-violet-50 dark:hover:bg-violet-500/15 transition-colors text-left"
          >
            {suggestedChipBody}
          </button>
        ) : (
          <span
            title={viewerSuggestedTitle}
            className="flex items-center gap-2 min-w-0 w-full pl-1 pr-2 py-1 rounded-full border border-dashed border-violet-300 dark:border-violet-500/40 bg-violet-50/60 dark:bg-violet-500/10"
          >
            {suggestedChipBody}
          </span>
        )
      ) : (
        <>
          <span className="flex items-center gap-2 min-w-0 flex-1" title="Synced from FreshService — read-only here">
            {ticket.assignedTech ? (
              <>
                <PersonAvatar name={ticket.assignedTech.name} photoUrl={ticket.assignedTech.photoUrl} />
                <AgentFirstName name={ticket.assignedTech.name} className="text-xs text-muted-foreground" />
              </>
            ) : (
              <UnassignedBadge variant={ctx.focus ? 'attentionMuted' : 'muted'} />
            )}
          </span>
          {!canSeeAi ? null : ticket.ai?.state === 'suggested' ? (
            canReview ? (
              <button
                onClick={() => ctx.setAiTicket(ticket)}
                title={ticket.assignedTech
                  ? `Already assigned to ${ticket.assignedTech.name} — AI suggested ${ticket.ai.techName || 'someone'} (informational)`
                  : `AI suggests ${ticket.ai.techName || 'a technician'} — review`}
                aria-label={ticket.assignedTech ? 'AI suggestion (already assigned)' : 'Review AI suggestion'}
                className={`tp-focus-ring p-1 rounded-md flex-shrink-0 ${
                  ticket.assignedTech
                    ? 'text-muted-foreground/50 hover:text-muted-foreground hover:bg-muted/50'
                    : 'text-indigo-500 hover:bg-indigo-50 dark:hover:bg-indigo-500/15'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            ) : (
              /* Non-reviewers: informational sparkle only — no modal, no API. */
              <span
                title={ticket.assignedTech
                  ? `Already assigned to ${ticket.assignedTech.name} — AI suggested ${ticket.ai.techName || 'someone'} (informational)`
                  : viewerSuggestedTitle}
                aria-label="AI suggestion — waiting on a reviewer's approval"
                className={`p-1 rounded-md flex-shrink-0 ${ticket.assignedTech ? 'text-muted-foreground/50' : 'text-indigo-400'}`}
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              </span>
            )
          ) : ticket.ai?.state === 'queued' ? (
            canReview ? (
              <button
                onClick={() => ctx.setAiTicket(ticket)}
                title="AI run queued for business hours"
                aria-label="AI run queued"
                className="tp-focus-ring p-1 rounded-md text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 flex-shrink-0"
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            ) : (
              <span
                title="AI run queued for business hours"
                aria-label="AI run queued"
                className="p-1 rounded-md text-indigo-300 flex-shrink-0"
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              </span>
            )
          ) : ticket.ai?.state === 'analyzing' ? null : canReview && !ticket.assignedTech && !resolvedLike ? (
            <button
              onClick={() => ctx.setAiTicket(ticket)}
              title="Ask AI to assign"
              aria-label="Ask AI to assign"
              className="tp-focus-ring p-1 rounded-md text-muted-foreground/50 hover:text-indigo-500 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 flex-shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </>
      )}
    </span>
  );
}

function renderStatus(ticket, ctx) {
  const { isEditable, fsRowEditable, removedLike, statusDefs } = ctx;
  // Parked (plans/PARKED_BUILD_PLAN.md): reads "Parked" here, whatever the
  // underlying Pending — open the ticket to change the date or unpark.
  if (ticket.parkedUntil && !removedLike) {
    return (
      <span className={`${ctx.cell('status')} py-1`} style={ctx.cellStyle('status')} title="Parked — waiting on purpose until its date. FreshService shows Pending.">
        <StatusPill status="Parked" size="sm" tone="slate" />
      </span>
    );
  }
  return (
    <span className={`${ctx.cell('status')} py-1 gap-1.5`} style={ctx.cellStyle('status')}>
      {(isEditable || fsRowEditable) && !removedLike ? (
        <StatusPicker
          ticketId={ticket.id}
          value={ticket.status}
          statusDefs={statusDefs}
          fsChange={fsRowEditable ? ((next) => ctx.fsStatusChange(ticket, next)) : null}
          onChanged={(next, prev) => {
            ctx.refreshAfterEdit();
            ctx.showToast(`${ticket.displayRef} → ${next}`, isEditable ? (async () => {
              try { await ticketsAPI.setStatus(ticket.id, prev); ctx.refreshAfterEdit(); } catch { /* refresh shows truth */ }
            }) : null);
          }}
          // Loud failures (Phase MB3): the server's own message when there is
          // one ("FreshService did not accept: status…"), a plain one otherwise.
          onError={(err, next) => {
            ctx.refreshAfterEdit();
            ctx.showToast(err?.response?.data?.message || err?.message || `Could not move ${ticket.displayRef} to ${next}`, null, { tone: 'red' });
          }}
        />
      ) : (
        <StatusPill status={ticket.status} size="sm" tone={statusToneFromDefs(statusDefs, ticket.status)} />
      )}
      {/* DS hand-over (Nov 2026): the column is narrow — the mark, with the team in words for the tooltip and readers. */}
      {ticket.handedOverTo && (
        <span className="inline-flex flex-none items-center text-primary" title={`Handed over to ${ticket.handedOverTo}`} data-testid="handed-over-mark">
          <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="sr-only">Handed over to {ticket.handedOverTo}</span>
        </span>
      )}
      {/* Focus view (17 Oct 2026): who acts next rides beside the status as
          quiet text instead of a column of its own. */}
      {ctx.focus && QUEUE_STATE_STYLES[ticket.state] && (
        <span className="min-w-0 truncate text-[11px] text-muted-foreground" title={QUEUE_STATE_STYLES[ticket.state].hint} data-testid="focus-state">
          {QUEUE_STATE_STYLES[ticket.state].label}
        </span>
      )}
    </span>
  );
}

function renderDue(ticket, ctx) {
  const { removedLike, resolvedLike, statusDefs } = ctx;
  return (
    <span className={`${ctx.cell('due')} ${ctx.cellPad}`} style={ctx.cellStyle('due')}>
      {removedLike
        ? <span className="text-xs text-muted-foreground/50">—</span>
        : ticket.parkedUntil
          ? <ParkedMark until={ticket.parkedUntil} kind={ticket.parkKind} />
          : resolvedLike
            ? <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold border bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-200 border-emerald-200 dark:border-emerald-500/30">Done</span>
            : ticket.dueBy
              ? <SlaChip value={ticket.dueBy} paused={baseStatusOf(statusDefs, ticket.status) === 'Pending'} calendarAware={ctx.slaCalendarAware} compact />
              : <span className="text-xs text-muted-foreground/50">—</span>}
    </span>
  );
}

function renderLastActivity(ticket, ctx) {
  return (
    <span
      className={`${ctx.cell('lastActivity')} ${ctx.cellPad} justify-end relative`}
      style={ctx.cellStyle('lastActivity')}
      title={ticket.lastActivityAt ? new Date(ticket.lastActivityAt).toLocaleString() : ''}
    >
      <span className="text-xs text-muted-foreground/75 whitespace-nowrap transition-opacity group-hover:opacity-0">
        {timeAgo(ticket.lastActivityAt || ticket.updatedAt)}
      </span>
      <Link
        to={ctx.ticketHref}
        state={ctx.linkState}
        onClick={(e) => { e.stopPropagation(); if (isModifiedClick(e)) return; e.preventDefault(); ctx.onOpenFull(ticket.id); }}
        title="Open full ticket"
        aria-label={`Open ${ticket.displayRef}`}
        className="tp-focus-ring absolute right-1 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded-md text-muted-foreground/75 hover:text-blue-600 dark:hover:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-500/15"
      >
        <ChevronRight className="w-4 h-4" aria-hidden="true" />
      </Link>
    </span>
  );
}

// Created (Phase QC → QA 08-24 #2): absolute · relative. Primary line is the
// Phase E day+time convention ("Aug 17, 9:14 AM", year spelled out off-year);
// the secondary keeps counting ("9d ago", "3w ago") instead of collapsing
// into a second copy of the date at the 7-day mark. Full timestamp on hover.
/**
 * "Due date" (opt-in column, 16 Sep 2026): the absolute deadline — the day
 * plus the time — with the countdown underneath so the two columns can be
 * used together or instead of each other. Sorts by dueBy like "Due".
 */
function renderDueDate(ticket, ctx) {
  const { removedLike, resolvedLike, statusDefs } = ctx;
  const d = ticket.dueBy ? new Date(ticket.dueBy) : null;
  const valid = d && !Number.isNaN(d.getTime());
  const info = valid && !removedLike && !resolvedLike ? dueIn(ticket.dueBy) : null;
  const paused = valid && baseStatusOf(statusDefs, ticket.status) === 'Pending';
  const tone = !info || paused ? 'text-muted-foreground/75' : info.state === 'over' ? 'text-red-600 dark:text-red-300' : info.state === 'warn' ? 'text-amber-700 dark:text-amber-200' : 'text-muted-foreground/75';
  return (
    <span
      className={`${ctx.cell('dueDate')} ${ctx.cellPad} flex-col !items-start justify-center gap-0.5`}
      style={ctx.cellStyle('dueDate')}
      title={valid ? d.toLocaleString() : undefined}
    >
      {valid ? (
        <>
          <span className={`block w-full text-xs truncate tabular-nums ${removedLike ? 'text-muted-foreground/50' : 'text-foreground/85'}`}>{formatDayTime(d)}</span>
          <span className={`block w-full text-[10px] truncate ${tone}`}>
            {removedLike ? '—' : resolvedLike ? 'done' : paused ? 'paused' : info ? (info.state === 'over' ? info.label : `in ${info.label.replace(/ left$/, '')}`) : ''}
          </span>
        </>
      ) : <span className="text-xs text-muted-foreground/50">—</span>}
    </span>
  );
}

function renderCreatedAt(ticket, ctx) {
  const d = ticket.createdAt ? new Date(ticket.createdAt) : null;
  const dateLabel = d && !Number.isNaN(d.getTime()) ? formatDayTime(d) : null;
  return (
    <span
      className={`${ctx.cell('createdAt')} ${ctx.cellPad} flex-col !items-start justify-center gap-0.5`}
      style={ctx.cellStyle('createdAt')}
      title={dateLabel ? d.toLocaleString() : undefined}
    >
      {dateLabel ? (
        <>
          <span className="block w-full text-xs text-muted-foreground truncate">{dateLabel}</span>
          <span className="block w-full text-[10px] text-muted-foreground/75 truncate">{timeAgoShort(ticket.createdAt)}</span>
        </>
      ) : (
        <span className="text-xs text-muted-foreground/50">—</span>
      )}
    </span>
  );
}

function renderSource(ticket, ctx) {
  const label = ticketSourceLabel(ticket.source);
  return (
    <span className={`${ctx.cell('source')} ${ctx.cellPad}`} style={ctx.cellStyle('source')} title={label || undefined}>
      {label
        ? <span className="text-xs text-muted-foreground truncate">{label}</span>
        : <span className="text-xs text-muted-foreground/50">—</span>}
    </span>
  );
}

// Department and City apart (QA 11-24 #1). tickets.department is
// FreshService's "department", which is the office CITY in this tenant, so it
// feeds the City column (and sort=department, which orders by that column).
// Department is the requester's Entra job class without its level
// ("Contracts III" → Contracts) — derived per row, so it has no server sort.
function renderDepartment(ticket, ctx) {
  const dept = departmentOf(ticketRequesterPlace(ticket));
  return (
    <span className={`${ctx.cell('department')} ${ctx.cellPad}`} style={ctx.cellStyle('department')} title={dept || undefined}>
      {dept
        ? <span className="text-xs text-muted-foreground truncate">{dept}</span>
        : <span className="text-xs text-muted-foreground/50">—</span>}
    </span>
  );
}

function renderCity(ticket, ctx) {
  const city = cityOf(ticketRequesterPlace(ticket));
  return (
    <span className={`${ctx.cell('city')} ${ctx.cellPad}`} style={ctx.cellStyle('city')} title={city || undefined}>
      {city
        ? <span className="text-xs text-muted-foreground truncate">{city}</span>
        : <span className="text-xs text-muted-foreground/50">—</span>}
    </span>
  );
}

function renderGroup(ticket, ctx) {
  const name = (ticket.groupId && ctx.groupNames.get(String(ticket.groupId)))
    || ticket.internalGroup?.name || null;
  return (
    <span className={`${ctx.cell('group')} ${ctx.cellPad}`} style={ctx.cellStyle('group')} title={name || undefined}>
      {name
        ? <span className="text-xs text-indigo-600 dark:text-indigo-300 font-medium truncate">{name}</span>
        : <span className="text-xs text-muted-foreground/50">—</span>}
    </span>
  );
}

/**
 * Inline priority dropdown for TP-born rows (FS-born rows stay read-only).
 * Lifted out of Tickets.jsx in Phase QX so the subject line AND the optional
 * Priority column share one picker. The menu renders in a body portal
 * (fixed, flip-up near the viewport bottom — the StatusPicker recipe) so the
 * list card's overflow-hidden can never clip it on the last row.
 * `withLabel` shows the priority word beside the dot (the column form).
 */
export function InlinePriorityPicker({ ticket, onChanged, withLabel = false }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef(null);
  const panelRef = useRef(null);
  const [panelPos, setPanelPos] = useState(null);

  const place = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const PANEL_W = 128;
    const left = Math.min(rect.left, window.innerWidth - PANEL_W - 8);
    const spaceBelow = window.innerHeight - rect.bottom;
    if (spaceBelow < 150 && rect.top > spaceBelow) setPanelPos({ left, bottom: window.innerHeight - rect.top + 4 });
    else setPanelPos({ left, top: rect.bottom + 4 });
  };

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => {
      if (rootRef.current?.contains(e.target) || panelRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    const onMove = () => place();
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [open]);

  useLayoutEffect(() => { if (open) place(); }, [open]);
  useEffect(() => { if (!open) setPanelPos(null); }, [open]);

  const pick = async (p) => {
    setBusy(true);
    try {
      await ticketsAPI.update(ticket.id, { priority: p });
      onChanged?.();
    } catch { /* silent refresh shows the real state */ }
    setBusy(false);
    setOpen(false);
  };

  const currentLabel = PRIORITY_LABELS[ticket.priority] || ticket.priority;
  return (
    <span
      ref={rootRef}
      className="relative inline-flex max-w-full min-w-0"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        onClick={() => setOpen((v) => !v)}
        title="Change priority"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Priority ${currentLabel} — change`}
        className="tp-focus-ring rounded-md p-1 -m-1 hover:bg-blue-100/60 dark:hover:bg-blue-500/15 inline-flex max-w-full min-w-0 items-center"
      >
        {busy
          ? <Loader2 className="w-3 h-3 animate-spin text-muted-foreground/75" aria-hidden="true" />
          : <PriorityDot priority={ticket.priority} withLabel={withLabel} />}
      </button>
      {open && panelPos && createPortal(
        <span
          ref={panelRef}
          role="listbox"
          aria-label="Change priority"
          className="fixed z-[60] w-32 tp-card rounded-lg shadow-soft p-1 flex flex-col animate-scaleIn"
          style={panelPos}
          onClick={(e) => e.stopPropagation()}
        >
          {[1, 2, 3, 4].map((p) => (
            <button
              key={p}
              role="option"
              aria-selected={ticket.priority === p}
              onClick={() => pick(p)}
              className={`tp-focus-ring px-2 py-1 text-xs rounded-md hover:bg-blue-50 dark:hover:bg-blue-500/15 text-left ${ticket.priority === p ? 'bg-blue-50 dark:bg-blue-500/15' : ''}`}
            >
              <PriorityDot priority={p} withLabel />
            </button>
          ))}
        </span>,
        document.body,
      )}
    </span>
  );
}

// Priority column (Phase QX — QA 08-27 #2): dot + word. TP-born rows get the
// same picker the subject line uses (origin-aware editing); FS-born rows are
// read-only with the FreshService note in the tooltip.
function renderPriority(ticket, ctx) {
  const label = PRIORITY_LABELS[ticket.priority] || `P${ticket.priority}`;
  return (
    <span className={`${ctx.cell('priority')} py-1`} style={ctx.cellStyle('priority')}>
      {ctx.isEditable
        ? <InlinePriorityPicker ticket={ticket} onChanged={ctx.refreshAfterEdit} withLabel />
        : <PriorityDot priority={ticket.priority} withLabel title={`Priority: ${label} — synced from FreshService, read-only here`} />}
    </span>
  );
}

// State column (Phase QX — QA 08-27 #3): the server-derived FS-style "who
// acts next" state (`ticket.state`, ticketService.deriveQueueState). The pill
// carries the per-state derivation + the incomplete-history caveat in its
// tooltip; the header repeats the precedence. No server sort: it is derived
// per page from thread + SLA data, not stored — if a sort is ever demanded,
// follow the `_statusRankedPage` bucket pattern in ticketService.
export const STATE_COLUMN_TITLE = `Who acts next — Requester replied › Re-opened › Response due › New. Resolved and closed tickets show "—"; a paused (Pending) ticket shows "—" too unless it was re-opened and no agent has replied since, which still reads "Re-opened". ${QUEUE_STATE_NOTE}`;
function renderState(ticket, ctx) {
  return (
    <span className={`${ctx.cell('state')} py-1`} style={ctx.cellStyle('state')}>
      <QueueStatePill state={ticket.state} />
    </span>
  );
}

// Reopened column (QA 09-25 #1): how many times the ticket came back from
// Resolved/Closed and stayed back (automation flips closed again inside 10
// minutes never count — ticketReopenService), plus how long ago the latest
// one was. Plain text, blank for never-reopened rows.
export const REOPENED_COLUMN_TITLE = 'Times reopened after being resolved or closed, and when it last happened — counted whatever status the ticket moved back to, Pending included. Automatic close-reopen-close flips within 10 minutes are not counted.';
export function reopenedLabel(ticket) {
  const count = Number(ticket?.reopenCount) || 0;
  if (count <= 0) return null;
  const ago = ticket.reopenedAt ? timeAgoShort(ticket.reopenedAt) : null;
  return ago && ago !== '—' ? `${count}× · ${ago}` : `${count}×`;
}
function renderReopened(ticket, ctx) {
  const label = reopenedLabel(ticket);
  const at = ticket.reopenedAt ? new Date(ticket.reopenedAt) : null;
  return (
    <span
      className={`${ctx.cell('reopened')} ${ctx.cellPad}`}
      style={ctx.cellStyle('reopened')}
      title={label ? `Reopened ${ticket.reopenCount} time${ticket.reopenCount === 1 ? '' : 's'}${at && !Number.isNaN(at.getTime()) ? ` — last on ${at.toLocaleString()}` : ''}` : undefined}
    >
      {label ? (
        <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <RotateCcw className="w-3 h-3 flex-shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" />
          <span className="truncate">{label}</span>
        </span>
      ) : <span className="text-xs text-muted-foreground/50">—</span>}
    </span>
  );
}

// Occurrences (Simorgh Phase C, 27 Sep 2026): how often the alert or rule
// behind a ticket fired — tickets made by POST /alert-occurrences. Blank for
// ordinary tickets.
export const OCCURRENCES_COLUMN_TITLE = 'How often the monitoring alert or detection rule behind this ticket fired, and when it last did. Blank for ordinary tickets.';
export function occurrenceTitle(ticket) {
  const count = Number(ticket?.occurrenceCount) || 0;
  if (count <= 0) return undefined;
  const at = ticket.lastOccurrenceAt ? new Date(ticket.lastOccurrenceAt) : null;
  return [
    `Fired ${count} time${count === 1 ? '' : 's'}${at && !Number.isNaN(at.getTime()) ? ` — last on ${at.toLocaleString()}` : ''}`,
    ticket.lastOccurrenceSummary || null,
  ].filter(Boolean).join('\n');
}
export function occurrencesLabel(ticket) {
  const count = Number(ticket?.occurrenceCount) || 0;
  if (count <= 0) return null;
  const ago = ticket.lastOccurrenceAt ? timeAgoShort(ticket.lastOccurrenceAt) : null;
  return ago && ago !== '—' ? `${count}× · ${ago}` : `${count}×`;
}
/** Beside the subject: a quiet ×N once an alert ticket has repeated. */
export function OccurrenceMark({ ticket }) {
  const count = Number(ticket?.occurrenceCount) || 0;
  if (count < 2) return null;
  return (
    <span className="shrink-0 inline-flex items-center gap-0.5 text-[11px] font-medium tabular-nums text-amber-700 dark:text-amber-300" title={occurrenceTitle(ticket)} data-testid="occurrence-mark">
      <Repeat className="h-3 w-3" aria-hidden="true" />{count}×
    </span>
  );
}
function renderOccurrences(ticket, ctx) {
  const label = occurrencesLabel(ticket);
  return (
    <span className={`${ctx.cell('occurrences')} ${ctx.cellPad}`} style={ctx.cellStyle('occurrences')} title={occurrenceTitle(ticket)}>
      {label ? (
        <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <Repeat className="w-3 h-3 flex-shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" />
          <span className="truncate tabular-nums">{label}</span>
        </span>
      ) : <span className="text-xs text-muted-foreground/50">—</span>}
    </span>
  );
}

// ---------------------------------------------------------------- registry

/**
 * Column registry. Fields:
 *   key/label      identity + header/flyout text
 *   mandatory      cannot be hidden (subject pinned first; requester per QA 08-21 #2)
 *   defaultOn      today's visible set — an untouched user sees ZERO change
 *   sortField      backend sort key wired to the header button (null = unsortable)
 *   headerTitle    tooltip on the sort button
 *   headerClass    extra header alignment classes
 *   track          xl grid track (defaultWidth); minPx = resize floor (Phase QR)
 *   mdEssential    part of the fixed below-xl projection (renders at md even
 *                  when deselected; deselection only applies at xl+)
 *   render         cell renderer — subject is layout-owned in Tickets.jsx
 *                  (the title cell with its meta line), so it has none.
 */
export const QUEUE_COLUMNS = [
  { key: 'subject', label: 'Subject', mandatory: true, defaultOn: true, sortField: 'subject', track: 'minmax(0,2.4fr)', minPx: 240, mdEssential: true, render: null },
  { key: 'requester', label: 'Requester', mandatory: true, defaultOn: true, sortField: 'requester', headerTitle: 'Sort by requester name', track: '176px', minPx: 130, render: renderRequester },
  { key: 'category', label: 'Category', defaultOn: true, sortField: null, track: 'minmax(150px,1fr)', minPx: 120, mdEssential: true, render: renderCategory },
  { key: 'assignee', label: 'Assignee', defaultOn: true, sortField: null, track: '210px', minPx: 150, mdEssential: true, render: renderAssignee },
  { key: 'status', label: 'Status', defaultOn: true, sortField: 'status', headerTitle: 'Sort by status (Open first)', track: '116px', minPx: 90, mdEssential: true, render: renderStatus },
  // Phase QX (QA 08-27 #2/#3): opt-in, so an untouched user still sees zero
  // change (normalizeColumnKeys keeps stored sets intact; defaultOn false).
  // priority sorts server-side (already whitelisted; desc-first = Urgent
  // first via ASC_FIRST_SORTS exclusion in Tickets.jsx). state has NO server
  // sort — derived per page (see renderState); slice via the Awaiting/
  // Overdue quick cards instead.
  { key: 'priority', label: 'Priority', defaultOn: false, sortField: 'priority', headerTitle: 'Sort by priority (Urgent first)', track: '96px', minPx: 72, render: renderPriority },
  // 148px: "Requester replied" (the longest pill) needs ~123px of pill plus the
  // cell padding — at the planned 124px it truncated to "Requester repl…" in
  // the dev-stack screenshots. Users can still drag it down to minPx.
  { key: 'state', label: 'State', defaultOn: false, sortField: null, headerTitle: STATE_COLUMN_TITLE, track: '148px', minPx: 96, render: renderState },
  // Re-opened (QA 09-25 #1): opt-in; sorts on the latest stuck reopen, blanks last.
  { key: 'reopened', label: 'Reopened', defaultOn: false, sortField: 'reopenedAt', headerTitle: REOPENED_COLUMN_TITLE, track: '108px', minPx: 80, render: renderReopened },
  // Occurrences (Simorgh Phase C): opt-in; noisiest first.
  { key: 'occurrences', label: 'Occurrences', defaultOn: false, sortField: 'occurrences', headerTitle: OCCURRENCES_COLUMN_TITLE, track: '104px', minPx: 80, render: renderOccurrences },
  { key: 'due', label: 'Due', defaultOn: true, sortField: 'dueBy', headerTitle: 'Sort by due date (soonest first)', track: '88px', minPx: 70, mdEssential: true, render: renderDue },
  { key: 'dueDate', label: 'Due date', defaultOn: false, sortField: 'dueBy', headerTitle: 'Sort by due date (soonest first)', track: '132px', minPx: 104, render: renderDueDate },
  { key: 'lastActivity', label: 'Updated', defaultOn: true, sortField: 'updatedAt', track: '74px', minPx: 60, headerClass: 'justify-end', render: renderLastActivity },
  { key: 'createdAt', label: 'Created', defaultOn: false, sortField: 'createdAt', headerTitle: 'Sort by created date', track: '124px', minPx: 100, render: renderCreatedAt },
  { key: 'source', label: 'Source', defaultOn: false, sortField: 'source', track: '96px', minPx: 70, render: renderSource },
  { key: 'department', label: 'Department', defaultOn: false, sortField: null, headerTitle: "The requester's department, from Entra (job class without its level)", track: '130px', minPx: 100, render: renderDepartment },
  { key: 'city', label: 'City', defaultOn: false, sortField: 'department', headerTitle: 'Sort by city — the FreshService office (blanks last)', track: '110px', minPx: 80, render: renderCity },
  { key: 'group', label: 'Group', defaultOn: false, sortField: null, track: '120px', minPx: 90, render: renderGroup },
];

export const QUEUE_COLUMN_MAP = new Map(QUEUE_COLUMNS.map((c) => [c.key, c]));
export const DEFAULT_COLUMN_KEYS = QUEUE_COLUMNS.filter((c) => c.defaultOn).map((c) => c.key);

/**
 * Focus view (Vahid, 17 Oct 2026, in place of Roomy): the five things a
 * person acts on, whatever the Columns menu says, with the subject given the
 * room. Requester, office and category move to the line under the subject;
 * State rides beside Status; priority stays the row's left strip + dot.
 */
export const FOCUS_COLUMN_KEYS = Object.freeze(['subject', 'status', 'assignee', 'due', 'lastActivity']);
export const FOCUS_TRACKS = Object.freeze({
  subject: 'minmax(0,3fr)', status: 'minmax(200px,0.9fr)', assignee: '200px', due: '96px', lastActivity: '96px',
});

/**
 * Normalize a stored/foreign column list into a safe ordered key list:
 * unknown keys + dupes dropped, the mandatory pair (subject, requester)
 * inserted up front when missing, null/garbage → today's defaults. Subject is
 * mandatory but MOVABLE (16 Sep 2026 — "some people like requester first").
 */
export function normalizeColumnKeys(value) {
  if (!Array.isArray(value)) return [...DEFAULT_COLUMN_KEYS];
  const seen = new Set();
  const keys = [];
  for (const raw of value) {
    const k = String(raw);
    if (!QUEUE_COLUMN_MAP.has(k) || seen.has(k)) continue;
    seen.add(k);
    keys.push(k);
  }
  if (!keys.includes('requester')) keys.splice(keys.includes('subject') ? keys.indexOf('subject') + 1 : 0, 0, 'requester');
  if (!keys.includes('subject')) keys.unshift('subject');
  return keys;
}

/**
 * One computed gridTemplateColumns for header + rows (QC3): accent track,
 * then every chosen column — subject included — in user order. Applied at xl+ via the `--tp-q-grid` variable; the
 * below-xl templates stay hardcoded in Tickets.jsx (fixed essentials).
 *
 * Phase QR: `widths` ({key: px}, the CURRENT layout's user-resized columns)
 * pins those tracks to fixed px. With no widths the output is byte-identical
 * to the pre-QR template (zero-change default). Once ANY column is pinned the
 * unpinned subject swaps minmax(0,…) → minmax(minPx,…) so the overflow
 * wrapper's floor holds — subject keeps its flexible slack until the user
 * pins it directly.
 */
export function buildQueueGridTemplate(columnKeys, { widths = {}, floor = false, tracks = null } = {}) {
  const hasPinned = Object.keys(widths).length > 0 || floor;
  const subjectCol = QUEUE_COLUMN_MAP.get('subject');
  // `tracks` (Focus view) swaps a column's registry track for its own.
  const trackFor = (k) => tracks?.[k] || QUEUE_COLUMN_MAP.get(k).track;
  const subjectTrack = widths.subject != null
    ? `${widths.subject}px`
    : hasPinned
      ? trackFor('subject').replace('minmax(0,', `minmax(${subjectCol.minPx}px,`)
      : trackFor('subject');
  const trackOf = (k) => (k === 'subject' ? subjectTrack : widths[k] != null ? `${widths[k]}px` : trackFor(k));
  // Every track — subject included — sits where the user put it (16 Sep 2026).
  const ordered = columnKeys.filter((k) => QUEUE_COLUMN_MAP.has(k));
  const keys = ordered.includes('subject') ? ordered : ['subject', ...ordered];
  return ['6px', ...keys.map(trackOf)].join(' ');
}

// ------------------------------------------------- resizable widths (Phase QR)

export const MAX_COLUMN_PX = 800;
const WIDTHS_STORAGE_KEY = 'tp_queue_columnWidths';
const WIDTHS_PREF_KEY = 'queue.columnWidths';
// One list layout since Roomy went (17 Oct 2026); the stored value keeps its
// `compact` key, so widths people already set carry over.
const EMPTY_WIDTHS = () => ({ compact: {} });

/** Clamp a candidate px width to [registry minPx, 800]. */
export function clampColumnWidth(key, px) {
  const min = QUEUE_COLUMN_MAP.get(key)?.minPx ?? 60;
  return Math.min(MAX_COLUMN_PX, Math.max(min, Math.round(px)));
}

/**
 * Default px a column starts a keyboard/fallback resize from when it has no
 * pinned width and no measurable DOM rect: the first px figure in its track
 * ('150px' → 150, 'minmax(150px,1fr)' → 150), else the registry minPx
 * (subject's 'minmax(0,2.4fr)' has none).
 */
export function columnFallbackPx(key) {
  const col = QUEUE_COLUMN_MAP.get(key);
  if (!col) return 120;
  const m = col.track.match(/([\d.]+)px/);
  const parsed = m ? parseFloat(m[1]) : 0;
  return parsed > 0 ? parsed : col.minPx;
}

/**
 * Normalize a stored/foreign widths value into {compact:{key:px}}: other
 * layouts (the old `roomy`) and unknown keys dropped, non-numeric junk
 * dropped, survivors clamped.
 * Only user-resized keys are ever stored — unset keys keep registry tracks.
 */
export function normalizeColumnWidths(value) {
  const out = EMPTY_WIDTHS();
  if (!value || typeof value !== 'object') return out;
  for (const layout of ['compact']) {
    const src = value[layout];
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    for (const [k, v] of Object.entries(src)) {
      const n = Number(v);
      if (!QUEUE_COLUMN_MAP.has(k) || !Number.isFinite(n) || n <= 0) continue;
      out[layout][k] = clampColumnWidth(k, n);
    }
  }
  return out;
}

/**
 * Natural min width (px) of the xl grid once widths are pinned — pinned px
 * for resized columns, each remaining track's own px floor otherwise (subject
 * uses its minPx, matching the minmax swap in buildQueueGridTemplate). The
 * overflow wrapper (QR3) sets this as min-width so cells never collapse below
 * their floor; returns 0 with no pinned widths (no wrapper → today's layout).
 */
export function buildQueueGridMinWidth(columnKeys, { widths = {}, force = false, tracks = null } = {}) {
  if (Object.keys(widths).length === 0 && !force) return 0;
  const minOf = (key) => {
    if (widths[key] != null) return widths[key];
    const col = QUEUE_COLUMN_MAP.get(key);
    const m = (tracks?.[key] || col.track).match(/([\d.]+)px/);
    const parsed = m ? parseFloat(m[1]) : 0;
    return key === 'subject' ? Math.max(parsed, col.minPx) : parsed;
  };
  let sum = 6 + minOf('subject');
  for (const k of columnKeys) {
    if (k !== 'subject' && QUEUE_COLUMN_MAP.has(k)) sum += minOf(k);
  }
  return Math.round(sum);
}

/**
 * Per-user column widths (QR1) — {compact:{key:px}} under the
 * 'queue.columnWidths' preference. Same storage choreography as columnKeys in
 * Tickets.jsx: localStorage mirror ('tp_queue_columnWidths') paints instantly,
 * the server value WINS on load, writes are optimistic with a debounced
 * fire-and-forget PUT. Widths apply at xl+ only — below xl the hardcoded
 * essentials templates never read them (enforced by the GRID_* classes).
 */
export function useColumnWidths(workspaceId) {
  const [allWidths, setAllWidths] = useState(() => {
    try {
      return normalizeColumnWidths(JSON.parse(localStorage.getItem(WIDTHS_STORAGE_KEY) || 'null'));
    } catch { return EMPTY_WIDTHS(); }
  });
  const saveTimerRef = useRef(null);
  const persist = useCallback((next) => {
    try { localStorage.setItem(WIDTHS_STORAGE_KEY, JSON.stringify(next)); } catch { /* no-op */ }
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      ticketsAPI.setQueuePreference(WIDTHS_PREF_KEY, next).catch(() => { /* local mirror still applies */ });
    }, 600);
  }, []);
  useEffect(() => () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); }, []);
  useEffect(() => {
    let cancelled = false;
    ticketsAPI.getQueuePreference(WIDTHS_PREF_KEY)
      .then((res) => {
        if (cancelled) return;
        const value = res?.data?.value;
        if (!value || typeof value !== 'object') return; // never resized — keep defaults/mirror
        const next = normalizeColumnWidths(value);
        setAllWidths(next);
        try { localStorage.setItem(WIDTHS_STORAGE_KEY, JSON.stringify(next)); } catch { /* no-op */ }
      })
      .catch(() => { /* offline/legacy backend — the mirror already painted */ });
    return () => { cancelled = true; };
  }, [workspaceId]);

  // Board has no list columns; its (hidden) customizer state rides compact.
  const layoutKey = 'compact';
  const setWidth = useCallback((key, px) => {
    if (!QUEUE_COLUMN_MAP.has(key)) return;
    setAllWidths((prev) => {
      const next = { ...prev, [layoutKey]: { ...prev[layoutKey], [key]: clampColumnWidth(key, px) } };
      persist(next);
      return next;
    });
  }, [layoutKey, persist]);
  const resetWidth = useCallback((key) => {
    setAllWidths((prev) => {
      if (prev[layoutKey]?.[key] == null) return prev;
      const layer = { ...prev[layoutKey] };
      delete layer[key];
      const next = { ...prev, [layoutKey]: layer };
      persist(next);
      return next;
    });
  }, [layoutKey, persist]);
  const resetAllWidths = useCallback(() => {
    setAllWidths((prev) => {
      if (Object.keys(prev.compact).length === 0) return prev;
      const next = EMPTY_WIDTHS();
      persist(next);
      return next;
    });
  }, [persist]);

  return {
    widths: allWidths[layoutKey],
    setWidth,
    resetWidth,
    resetAllWidths,
    hasCustomWidths: Object.keys(allWidths.compact).length > 0,
  };
}

/**
 * 6px drag handle on the right edge of an xl header cell (QR2). Pointer
 * capture; every move calls onPreview(key, px) — the page writes the
 * recomputed template STRAIGHT to the list card's `--tp-q-grid` var (no React
 * render per move) — and pointerup commits once (debounced PUT behind it).
 * Keyboard: ←/→ nudge ±16px. Double-click resets the column. All its events
 * stopPropagation so the neighbouring sort button never sees them, and it
 * overlays only its own 6px sliver — sort clicks elsewhere pass untouched.
 * hidden below xl: stored widths are an xl+ concern only.
 */
export function ColumnResizeHandle({ colKey, label, minPx, value, onPreview, onCommit, onReset }) {
  const dragRef = useRef(null);
  const clamp = (px) => clampColumnWidth(colKey, px);
  // Live rendered width from the header cell itself (flexible tracks differ
  // from their registry defaults); pinned value / registry fallback when the
  // rect is unmeasurable (jsdom).
  const startWidth = (el) => {
    const w = el.parentElement?.getBoundingClientRect?.().width || 0;
    return w > 0 ? w : (value ?? columnFallbackPx(colKey));
  };

  const onPointerDown = (e) => {
    if (e.button !== 0 && e.pointerType !== 'touch') return;
    e.preventDefault();
    e.stopPropagation();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* jsdom */ }
    // Suppress text selection page-wide for the drag's duration — the pointer
    // sweeps across header labels and would smear a selection behind it.
    document.body.style.userSelect = 'none';
    dragRef.current = { startX: e.clientX, startW: startWidth(e.currentTarget), next: null };
  };
  const onPointerMove = (e) => {
    const d = dragRef.current;
    if (!d) return;
    e.stopPropagation();
    d.next = clamp(d.startW + (e.clientX - d.startX));
    onPreview(colKey, d.next);
  };
  const endDrag = (e) => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    e.stopPropagation();
    document.body.style.userSelect = '';
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* jsdom */ }
    if (d.next != null) onCommit(colKey, d.next);
  };
  const onKeyDown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    const base = value ?? startWidth(e.currentTarget);
    onCommit(colKey, clamp(base + (e.key === 'ArrowRight' ? 16 : -16)));
  };

  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      aria-valuemin={minPx}
      aria-valuemax={MAX_COLUMN_PX}
      aria-valuenow={value != null ? value : undefined}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={() => { dragRef.current = null; document.body.style.userSelect = ''; }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => { e.stopPropagation(); onReset(colKey); }}
      onKeyDown={onKeyDown}
      className="tp-focus-ring hidden qx:block absolute right-0 inset-y-0 w-[6px] z-10 cursor-col-resize touch-none select-none rounded-full transition-colors hover:bg-blue-300/70 active:bg-blue-400/80 focus-visible:bg-blue-300/70"
    />
  );
}

// ------------------------------------------------------------ columns menu

/**
 * Toolbar "Columns" flyout (QC4): checkbox list in display order with
 * drag-to-reorder (the filter rail's grip pattern, subject included), mandatory rows locked as
 * "Always shown", Reset-to-default footer. Same shell as FilterFlyout.
 * Hidden in board mode (the board has status columns, not these).
 */
export function QueueColumnsMenu({ value, onChange, hasCustomWidths = false, onResetWidths, columnMap = false, onColumnMapChange = null, sideArrows = false, onSideArrowsChange = null, freezeSubject = true, onFreezeSubjectChange = null, fixedKeys = null }) {
  // QA 10-28 #3: Focus shows a fixed set of columns, but the menu's switches
  // (Column map, Scroll arrows, Keep Subject in place, Reset widths) still
  // apply there. With `fixedKeys` the menu names the fixed set instead of
  // offering the column list.
  const fixed = Array.isArray(fixedKeys) && fixedKeys.length > 0;
  const [open, setOpen] = useState(false);
  // 17 Oct 2026 (Vahid): on a short window the menu ran off the bottom of the
  // screen and its switches (Scroll arrows, Reset) could not be reached. It is
  // capped to the room under the button; the column list shrinks first and the
  // switches + footer stay in view (the whole menu scrolls only if even they
  // do not fit).
  const [roomPx, setRoomPx] = useState(null);
  // QA 09-21 #12: on a touch screen (iPad) a `draggable` row swallows the tap
  // as a drag start and the checkbox never toggles. Coarse pointers get
  // non-draggable rows with ▲▼ buttons; mice keep drag-to-reorder.
  // (A test double that answers "matches" to every query is not a touch screen:
  // require coarse AND not fine.)
  const coarsePointer = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? Boolean(window.matchMedia('(pointer: coarse)')?.matches) && !window.matchMedia('(pointer: fine)')?.matches
    : false;
  const [dragKey, setDragKey] = useState(null);
  // QA 09-16 #5: where the drop WILL land — { key, before } — drawn as a blue
  // insertion line while dragging, so nothing is a guess.
  const [dropTarget, setDropTarget] = useState(null);
  // Display order while the menu is open: current visible order, then the
  // remaining registry columns — kept locally so a hidden column holds its
  // spot while the user rearranges (the stored value is visible-only).
  const [order, setOrder] = useState([]);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const measure = () => {
      const r = rootRef.current?.getBoundingClientRect();
      if (r) setRoomPx(Math.max(220, Math.floor(window.innerHeight - r.bottom - 12)));
    };
    measure();
    window.addEventListener('resize', measure);
    setOrder([
      ...value.filter((k) => QUEUE_COLUMN_MAP.has(k)),
      ...QUEUE_COLUMNS.map((c) => c.key).filter((k) => !value.includes(k)),
    ]);
    const onDoc = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('resize', measure); document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const visibleSet = new Set(value);
  const customized = !fixed && value.join(',') !== DEFAULT_COLUMN_KEYS.join(',');
  const emit = (nextOrder, nextVisible) => onChange(nextOrder.filter((k) => nextVisible.has(k)));

  const toggle = (key) => {
    if (QUEUE_COLUMN_MAP.get(key)?.mandatory) return;
    const nextVisible = new Set(visibleSet);
    if (nextVisible.has(key)) nextVisible.delete(key); else nextVisible.add(key);
    emit(order, nextVisible);
  };
  // Insert before (default) or after the target row — the indicator decided
  // which half of the row the pointer was in.
  const dropOn = (targetKey, before = true) => {
    const target = dropTarget && dropTarget.key === targetKey ? dropTarget : { key: targetKey, before };
    setDropTarget(null);
    if (!dragKey || dragKey === target.key) return;
    const next = order.filter((k) => k !== dragKey);
    const idx = next.indexOf(target.key);
    next.splice(target.before ? idx : idx + 1, 0, dragKey);
    setOrder(next);
    emit(next, visibleSet);
  };
  const moveBy = (key, delta) => {
    const from = order.indexOf(key);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= order.length) return;
    const next = order.filter((k) => k !== key);
    next.splice(to, 0, key);
    setOrder(next);
    emit(next, visibleSet);
  };
  const onRowDragOver = (e, key) => {
    if (!dragKey || dragKey === key) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const before = (e.clientY - rect.top) < rect.height / 2;
    if (!dropTarget || dropTarget.key !== key || dropTarget.before !== before) setDropTarget({ key, before });
  };
  const reset = () => {
    setOrder([
      ...DEFAULT_COLUMN_KEYS,
      ...QUEUE_COLUMNS.map((c) => c.key).filter((k) => !DEFAULT_COLUMN_KEYS.includes(k)),
    ]);
    onChange([...DEFAULT_COLUMN_KEYS]);
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={fixed ? 'Focus shows a fixed set of columns; the list switches still apply' : "Choose and reorder the list's columns (applies on large screens)"}
        className={`tp-focus-ring relative inline-flex h-9 items-center gap-1.5 text-sm rounded-lg px-2.5 border transition-colors ${
          customized ? 'bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200 border-blue-200 dark:border-blue-500/30 font-medium' : 'bg-card text-foreground/85 border-input hover:border-blue-300 dark:hover:border-blue-500/40'
        }`}
      >
        <Columns3 className={`w-4 h-4 ${customized ? 'text-blue-500' : 'text-muted-foreground/75'}`} aria-hidden="true" />
        Columns
        <ChevronDown className={`w-3.5 h-3.5 ${customized ? 'text-blue-500' : 'text-muted-foreground/75'}`} aria-hidden="true" />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Customize columns"
          data-testid="columns-menu"
          style={roomPx ? { maxHeight: `${roomPx}px` } : undefined}
          className="absolute top-full mt-1 z-30 left-0 w-64 tp-card rounded-lg shadow-soft p-2 animate-scaleIn flex flex-col overflow-y-auto settings-scrollbar"
        >
          {fixed ? (
            <div className="flex-none px-2 pb-2 border-b border-border/60" data-testid="columns-menu-fixed">
              <p className="text-sm font-medium text-foreground/85">Focus keeps five columns</p>
              <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                {fixedKeys.map((k) => QUEUE_COLUMN_MAP.get(k)?.label || k).join(' · ')}. Requester, office and category sit under the subject. To pick your own columns, switch to Dense or Compact.
              </p>
            </div>
          ) : (
            <p className="flex-none px-2 pb-1.5 text-[11px] text-muted-foreground/75 border-b border-border/60">
              {coarsePointer ? 'Use the arrows to reorder' : 'Drag a row to reorder'} · applies on large screens (smaller screens keep the essentials)
            </p>
          )}
          {!fixed && <ul className="min-h-[6rem] flex-1 max-h-[min(60vh,26rem)] overflow-y-auto settings-scrollbar -mx-0.5 mt-1" onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDropTarget(null); }}>
            {order.map((key) => {
              const col = QUEUE_COLUMN_MAP.get(key);
              if (!col) return null;
              const dragging = dragKey === key;
              const pinned = false; // subject moves too (16 Sep 2026); mandatory rows only lock their checkbox
              const isTarget = dropTarget?.key === key && dragKey && dragKey !== key;
              return (
                <li
                  key={key}
                  draggable={!pinned && !coarsePointer}
                  onDragStart={(e) => { if (pinned || coarsePointer) return; setDragKey(key); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', key); } catch { /* jsdom */ } }}
                  onDragEnd={() => { setDragKey(null); setDropTarget(null); }}
                  onDragOver={(e) => onRowDragOver(e, key)}
                  onDrop={(e) => { e.preventDefault(); dropOn(key); }}
                  data-drop-indicator={isTarget ? (dropTarget.before ? 'before' : 'after') : undefined}
                  className={`relative select-none transition-[opacity,transform] duration-150 ease-soft ${
                    dragging ? 'opacity-40 scale-[0.98]' : ''
                  } ${isTarget && dropTarget.before ? 'translate-y-[3px]' : isTarget ? '-translate-y-[3px]' : ''}`}
                >
                  {/* Insertion line: exactly where the dragged column will land. */}
                  {isTarget && (
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-blue-500 shadow-[0_0_0_2px_rgb(59_130_246_/_0.25)] animate-fadeIn ${dropTarget.before ? '-top-px' : '-bottom-px'}`}
                    />
                  )}
                  <label className={`flex items-center gap-2 px-1.5 py-1.5 rounded-md text-sm text-foreground/85 ${coarsePointer ? '' : 'cursor-grab active:cursor-grabbing'} ${dragging ? 'bg-blue-50 ring-1 ring-blue-200 dark:bg-blue-500/15 dark:ring-blue-500/30' : 'hover:bg-blue-50 dark:hover:bg-blue-500/15'}`}>
                    {coarsePointer ? (
                      <span className="flex flex-shrink-0 flex-col -my-1" data-testid={`column-move-${key}`}>
                        <button type="button" onClick={(e) => { e.preventDefault(); moveBy(key, -1); }} aria-label={`Move ${col.label} column up`} className="tp-focus-ring rounded px-1 text-muted-foreground/60 hover:text-foreground leading-none min-h-[20px]">▲</button>
                        <button type="button" onClick={(e) => { e.preventDefault(); moveBy(key, 1); }} aria-label={`Move ${col.label} column down`} className="tp-focus-ring rounded px-1 text-muted-foreground/60 hover:text-foreground leading-none min-h-[20px]">▼</button>
                      </span>
                    ) : (
                      <span
                        onKeyDown={(e) => {
                          if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); moveBy(key, e.key === 'ArrowUp' ? -1 : 1); }
                        }}
                        tabIndex={pinned ? -1 : 0}
                        role="button"
                        title={pinned ? undefined : 'Drag the row to reorder · Alt+↑/↓ moves with the keyboard'}
                        aria-label={pinned ? undefined : `Reorder ${col.label} column`}
                        className={pinned ? 'w-3.5 flex-shrink-0' : 'tp-focus-ring rounded cursor-grab active:cursor-grabbing text-muted-foreground/50 hover:text-muted-foreground flex-shrink-0'}
                      >
                        {!pinned && <GripVertical className="w-3.5 h-3.5" aria-hidden="true" />}
                      </span>
                    )}
                    <input
                      type="checkbox"
                      draggable={false}
                      checked={visibleSet.has(key)}
                      disabled={Boolean(col.mandatory)}
                      onChange={() => toggle(key)}
                      aria-label={`${col.label} column`}
                      className="tp-focus-ring rounded border-input text-blue-600 dark:text-blue-300 disabled:opacity-50"
                    />
                    <span className="truncate flex-1">{col.label}</span>
                    {col.mandatory && <span className="text-[10px] text-muted-foreground/75 flex-shrink-0">Always shown</span>}
                  </label>
                </li>
              );
            })}
          </ul>}
          {/* Column map (2 Oct 2026): a personal, opt-in row of jump links +
              a mini-map over the list when it scrolls sideways. */}
          {onColumnMapChange && (
            <label title="Jump links and a mini-map above the list when it scrolls sideways. Just for you." className="flex-none mt-1 flex items-start gap-2 px-1.5 py-1.5 rounded-md border-t border-border/60 pt-2 cursor-pointer hover:bg-muted/60">
              <input
                type="checkbox"
                role="switch"
                checked={columnMap}
                onChange={(e) => onColumnMapChange(e.target.checked)}
                className="tp-focus-ring mt-0.5 rounded border-input text-blue-600 dark:text-blue-300"
              />
              <span className="min-w-0">
                <span className="block text-sm text-foreground/85">Column map</span>
                <span className="block text-[11px] leading-snug text-muted-foreground/75 truncate">Jump links above a wide list</span>
              </span>
            </label>
          )}
          {/* Scroll arrows (QA 10-07 #1): the round arrows sat on top of the
              rows. They are now a personal choice, off until someone wants
              them; dragging, Shift + wheel and the arrow keys always work. */}
          {onSideArrowsChange && (
            <label title="Round arrows over the list that page it sideways. Without them: drag the list, Shift + wheel, or the arrow keys. Just for you." className="flex-none flex items-start gap-2 px-1.5 py-1.5 rounded-md cursor-pointer hover:bg-muted/60">
              <input
                type="checkbox"
                role="switch"
                checked={sideArrows}
                onChange={(e) => onSideArrowsChange(e.target.checked)}
                className="tp-focus-ring mt-0.5 rounded border-input text-blue-600 dark:text-blue-300"
              />
              <span className="min-w-0">
                <span className="block text-sm text-foreground/85">Scroll arrows</span>
                <span className="block text-[11px] leading-snug text-muted-foreground/75 truncate">Arrows that page the list sideways</span>
              </span>
            </label>
          )}
          {/* Keep Subject in place (17 Oct 2026): off, the whole row scrolls
              sideways, subject included. */}
          {onFreezeSubjectChange && (
            <label title="The Subject column stays put while the other columns scroll sideways. Off: the whole row scrolls. Just for you." className="flex-none flex items-start gap-2 px-1.5 py-1.5 rounded-md cursor-pointer hover:bg-muted/60">
              <input
                type="checkbox"
                role="switch"
                checked={freezeSubject}
                onChange={(e) => onFreezeSubjectChange(e.target.checked)}
                className="tp-focus-ring mt-0.5 rounded border-input text-blue-600 dark:text-blue-300"
              />
              <span className="min-w-0">
                <span className="block text-sm text-foreground/85">Keep Subject in place</span>
                <span className="block text-[11px] leading-snug text-muted-foreground/75 truncate">Stays put while columns scroll</span>
              </span>
            </label>
          )}
          {/* Footer: column-set reset (QC4) beside the width reset (QR3) —
              two different customizations, two explicit ways back. */}
          <div className="flex-none mt-1.5 flex items-stretch gap-1 border-t border-border/60 pt-1">
            {!fixed && <button
              onClick={reset}
              disabled={!customized}
              title="Restore the default column set and order"
              className="tp-focus-ring flex-1 inline-flex items-center justify-center gap-1.5 px-2 py-1.5 text-xs font-semibold text-muted-foreground hover:text-blue-700 dark:hover:text-blue-200 hover:bg-blue-50 dark:hover:bg-blue-500/15 rounded-md disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
            >
              <RotateCcw className="w-3 h-3" aria-hidden="true" />
              Reset columns
            </button>}
            <button
              onClick={onResetWidths}
              disabled={!hasCustomWidths}
              title="Clear every column width you've dragged (both list layouts)"
              className="tp-focus-ring flex-1 inline-flex items-center justify-center gap-1.5 px-2 py-1.5 text-xs font-semibold text-muted-foreground hover:text-blue-700 dark:hover:text-blue-200 hover:bg-blue-50 dark:hover:bg-blue-500/15 rounded-md disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
            >
              <MoveHorizontal className="w-3 h-3" aria-hidden="true" />
              Reset widths
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
