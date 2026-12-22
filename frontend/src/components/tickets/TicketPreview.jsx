import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { requesterIntegrationIdentity } from '../../utils/integrationIdentity';

const PEEK_WIDTH_KEY = 'tp_peek_width';
const PEEK_MIN = 400;
import { rememberTicket } from '../../utils/recentSearches';
import { IntegrationAvatar } from './IntegrationAvatar';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity, ArrowRightLeft, Bot, CalendarDays, Check, ChevronDown, ChevronUp, ExternalLink, Forward, Inbox,
  Loader2, Lock, Mail, MapPin, Pencil, Phone, Sparkles, Trash2, UserPlus, VolumeX, X,
} from 'lucide-react';
import {
  ExternalChip, MirrorChip, OriginChip, LinkedText, PersonAvatar, PriorityDot, ProvenanceChip, SlaChip, SlaTargetChip, StateChip, StatusPill, TagChip, TypePill, PRIORITY_LABELS, isConversationEntry, pipelineRunLabel, pipelineTriggerLabel, ticketCategoryLabels, freshserviceEnabledFrom,
} from './ticketUi';
import FsProvenanceLine from './FsProvenanceLine';
import { TicketHtml } from './InlineImageBody';
import AssigneePicker from './AssigneePicker';
import EscalationNote from './EscalationNote';
import AiAssignModal from './AiAssignModal';
import { PinnedCardChipsRow } from './PinnedIntakeCard';
import RecipientsLine from './RecipientsLine';
import FsSyncConfirm from './FsSyncConfirm';
import HandOverDialog from './HandOverDialog';
import { handOverHidesOtherTeams, handedOverLabel, handedOverOf, pickerHandOverTeamsFrom, ticketMayHandOver } from '../../utils/handOver';
import { assignmentAPI, ticketsAPI } from '../../services/api';
import { baseStatusOf, fsBornStatusNames, isTerminalStatus, statusDefsFromMeta, statusToneFromDefs } from './statusDefs';
import { mayTakeTicket } from '../../utils/assignToMe';
import { FRESHSERVICE_DOMAIN } from '../tech-detail/constants';
import { useWorkspaceRole } from '../nav/navDestinations';
import { looksLikeRealHtml } from '../../utils/htmlContent';
import { agoWords } from '../../utils/ticketDates';
import { readHideMachinePreference } from './activityKind';
import { HistoryRow } from './TicketHistoryTimeline';
import { buildHistoryItems, countMachine } from '../../utils/ticketHistory';
import { cityOf, departmentOf, ticketRequesterPlace, useDepartmentMap } from '../../utils/requesterDepartment';

import { TicketTimeProvider, makeTicketTime, ticketZones } from './TicketTime';
import { useViewerTime } from '../../utils/viewerTimeZone';
import { useWorkspaceOptional } from '../../contexts/WorkspaceContext';
import { familyConfirmText, needsFamilyConfirm, useFamilyParentConfirm } from './FamilyParentConfirm';
// Known-tag detector (QA 08-06 #5): plain text carrying angle-bracket tokens
// like <Processed> renders via the plain-text branch with the tokens intact.
function looksLikeHtml(s) {
  return looksLikeRealHtml(s);
}

const TABS = [
  { key: 'details', label: 'Details' },
  { key: 'conversation', label: 'Conversation' },
  { key: 'activity', label: 'Activity' },
];

/**
 * Peek drawer: a fixed overlay that slides in from the right WITHOUT
 * reflowing the queue — the list keeps its exact layout underneath and stays
 * clickable, so single-clicking other rows (or ↑/↓) walks tickets in place.
 * Double-click still opens the full page.
 */
export default function TicketPreview({ ticketId, meta, metaPending = false, pulse = 0, onClose, onChanged, onStep, stepInfo }) {
  // The ticket page's one time-zone rule, in the peek too (review round 1).
  const { currentWorkspace } = useWorkspaceOptional() || {};
  const viewerTime = useViewerTime(meta?.actor?.viewerTime || null);
  const zones = ticketZones({ profileZone: meta?.actor?.timeZone, viewerTime, workspaceZone: currentWorkspace?.defaultTimezone, ready: Boolean(meta) });
  const tt = makeTicketTime(zones);
  const listZone = zones.viewerZone; // the same text where its clock matches the workspace's
  const navigate = useNavigate();
  const location = useLocation();
  const departmentMap = useDepartmentMap();
  // Return address so /tickets/:id's Back control comes back to the exact
  // originating queue view (filters + peek param intact).
  const openFullTicket = () => navigate(`/tickets/${ticketId}`, {
    state: { from: `${location.pathname}${location.search}` },
  });
  const [ticket, setTicket] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('details');
  const [saving, setSaving] = useState(null);
  const [confirmPickup, setConfirmPickup] = useState(false);

  // Abort the in-flight fetch when the user steps to another ticket (or closes)
  // so rapid ↑/↓ stepping doesn't pile up stale requests against the browser's
  // 6-connection limit. The peek also skips the live FreshService reconcile
  // (reconcile:false) — that check belongs on the full detail page, not on a
  // quick preview fired once per step.
  const abortRef = useRef(null);
  const load = useCallback(async ({ silent = false } = {}) => {
    if (!ticketId) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    if (!silent) setIsLoading(true);
    try {
      const res = await ticketsAPI.get(ticketId, { reconcile: false, signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      setTicket(res.data);
      if (!silent) rememberTicket(res.data); // Search v2: "Recently viewed"
      setError(null);
    } catch (err) {
      if (ctrl.signal.aborted || err.code === 'ERR_CANCELED' || err.name === 'CanceledError') return;
      setError(err.response?.data?.message || err.message);
    } finally {
      if (!ctrl.signal.aborted) setIsLoading(false);
    }
  }, [ticketId]);

  useEffect(() => { setTab('details'); setConfirmPickup(false); load(); }, [load]);
  useEffect(() => () => abortRef.current?.abort(), []);

  // Featured custom field (Phase 2): mirrors the queue-row chip as a Details
  // line. One fetch per mount — the peek outlives individual ticket steps.
  const [featuredDef, setFeaturedDef] = useState(null);
  useEffect(() => {
    let cancelled = false;
    Promise.resolve()
      .then(() => ticketsAPI.customFieldDefinitions())
      .then((res) => { if (!cancelled) setFeaturedDef((res?.data || []).find((d) => d.isFeatured) || null); })
      .catch(() => { if (!cancelled) setFeaturedDef(null); });
    return () => { cancelled = true; };
  }, []);
  const featuredValue = featuredDef ? ticket?.customFields?.[featuredDef.key] : null;

  // SSE-driven refresh: the queue bumps `pulse` whenever tickets change.
  useEffect(() => { if (pulse > 0) load({ silent: true }); }, [pulse, load]);

  // Requester enrichment: Entra photo + their helpdesk history (both cached
  // server-side / cheap counts, keyed so stepping tickets re-fetches).
  const requesterEmail = ticket?.requester?.email || null;
  const requesterId = ticket?.requester?.id || null;
  const [peekWidth, setPeekWidth] = useState(() => { try { const v = Number(localStorage.getItem(PEEK_WIDTH_KEY)); return v >= PEEK_MIN ? v : null; } catch { return null; } });
  const startPeekResize = useCallback((e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const max = Math.floor(window.innerWidth * 0.6);
    const onMove = (ev) => setPeekWidth(Math.min(max, Math.max(PEEK_MIN, Math.round(window.innerWidth - ev.clientX))));
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setPeekWidth((w) => { try { if (w) localStorage.setItem(PEEK_WIDTH_KEY, String(w)); } catch { /* no-op */ } return w; });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);
  const [requesterPhoto, setRequesterPhoto] = useState(null);
  const [requesterStats, setRequesterStats] = useState(null);
  useEffect(() => {
    let cancelled = false;
    setRequesterPhoto(null);
    if (!requesterEmail) return undefined;
    ticketsAPI.requesterPhoto(requesterEmail)
      .then((res) => { if (!cancelled) setRequesterPhoto(res.data?.photo || null); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [requesterEmail]);
  useEffect(() => {
    let cancelled = false;
    setRequesterStats(null);
    if (!requesterId) return undefined;
    ticketsAPI.requesterStats(requesterId)
      .then((res) => { if (!cancelled) setRequesterStats(res.data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [requesterId]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const isNative = ticket?.origin === 'ticketpulse';
  // Workspace status registry (Phase 8b): TP-born tickets edit against it
  // (custom statuses included); FS-born stay canonical. Base-aware terminal/
  // paused checks keep custom statuses honest in the chips below.
  const statusDefs = useMemo(() => statusDefsFromMeta(meta), [meta]);
  const statusOptions = useMemo(
    () => (ticket?.origin === 'ticketpulse' ? statusDefs.map((d) => d.name) : fsBornStatusNames(statusDefs)),
    [ticket?.origin, statusDefs],
  );
  const ticketTerminal = ticket ? isTerminalStatus(statusDefs, ticket.status) : false;
  const ticketSlaPaused = ticket ? baseStatusOf(statusDefs, ticket.status) === 'Pending' : false;
  const ticketingOn = meta?.nativeTicketingEnabled !== false;
  // FreshService switch (25 Nov 2026): Off hides every FreshService affordance
  // (no FS link, no write-back). An old meta without the flag reads as on.
  // "Hold" (nothing FreshService-only) applies only while the caller says
  // meta is still loading (`metaPending`); a missing or failed meta otherwise
  // falls back to today's default, FreshService on.
  const fsHold = metaPending && !meta;
  const fsOn = !fsHold && freshserviceEnabledFrom(meta);
  const fsUrl = ticket?.freshserviceTicketId && fsOn
    ? `https://${FRESHSERVICE_DOMAIN}/a/tickets/${ticket.freshserviceTicketId}`
    : null;
  const canWrite = isNative && ticketingOn;
  // AI assignment/review ACTIONS are reviewer/admin only — those endpoints are
  // reviewer-gated server-side, so agents/viewers must not get clickable
  // affordances. SEEING the pending suggestion is member-wide (read/act split,
  // QA 08-19 #2): any signed-in role reaches this drawer, so canSeeAi keys off
  // having a workspace role at all — unless the workspace keeps suggestions to
  // reviewers and admins (QA 12-03 #1). The server already strips the AI runs
  // then (aiSuggestionsHidden); this is the second lock, same rule as the list.
  const wsRole = useWorkspaceRole();
  const canReview = wsRole === 'admin' || wsRole === 'reviewer';
  const canSeeAi = Boolean(wsRole) && ticket?.aiSuggestionsHidden !== true
    && (canReview || meta?.aiSuggestionsForBasic !== false);
  // "Assign to me" (was "Pick up"; Dec 2026): may still take the ticket from
  // someone else, but never a closed, resolved, removed or handed-over one
  // (utils/assignToMe).
  const canPickUp = mayTakeTicket({ ticket, canWrite, technicianId: meta?.actor?.technicianId, statusDefs });
  // DS hand-over (Nov 2026): "Hand over to <team>" in the picker opens the dialog here.
  const [handOverTeam, setHandOverTeam] = useState(null);
  const pickerHandOverTeams = useMemo(() => (
    ticket && meta?.forwardAvailable !== false && ticketMayHandOver(ticket, meta, (st) => baseStatusOf(statusDefs, st))
      ? pickerHandOverTeamsFrom(meta) : []
  ), [ticket, meta, statusDefs]);

  const act = useCallback(async (field, fn) => {
    setSaving(field);
    try {
      await fn();
      await load({ silent: true });
      onChanged?.();
    } catch (err) {
      setError(err.response?.data?.message || err.message);
    } finally {
      setSaving(null);
    }
  }, [load, onChanged]);
  // QA 12-18 #4 (review round 1): "Assign to me" on a family parent asks first.
  const familyAsk = useFamilyParentConfirm();
  const pickUpNow = async () => {
    const me = meta?.actor?.technicianId;
    let extra = null;
    if (needsFamilyConfirm(ticket?.familyParent, ticket?.assignedTechId, me)) {
      if (!(await familyAsk.confirm(familyConfirmText(ticket.familyParent)))) return;
      extra = { confirmFamilyParent: true };
    }
    act('pickup', () => (extra ? ticketsAPI.assign(ticketId, me, extra) : ticketsAPI.assign(ticketId, me)));
  };

  // FS-born tickets take confirmed write-backs for the assignee (same flow as
  // the full detail page): show the picker, but writes go to FreshService after
  // a confirmation. AssigneePicker hides local agents on FS-born tickets.
  const fsEditable = !isNative && Boolean(ticket?.freshserviceTicketId) && fsOn;
  const [fsConfirm, setFsConfirm] = useState(null); // { changes, payload, resolve, reject }
  const [fsBusy, setFsBusy] = useState(false);
  const [fsError, setFsError] = useState(null);
  const requestFsSync = useCallback((changes, payload) => new Promise((resolve, reject) => {
    setFsError(null);
    setFsConfirm({ changes, payload, resolve, reject });
  }), []);
  const runFsSync = async () => {
    if (!fsConfirm) return;
    setFsBusy(true); setFsError(null);
    try {
      const res = await ticketsAPI.fsUpdate(ticketId, fsConfirm.payload);
      await load({ silent: true });
      onChanged?.();
      // Resolve WITH the {success, data} envelope so the awaiting picker sees
      // data.aiOverride and can raise the "why the override?" prompt (QA 08-04 #9).
      fsConfirm.resolve?.(res);
      setFsConfirm(null);
    } catch (err) {
      setFsError(err.response?.data?.message || err.message || 'FreshService rejected the change');
      // A timeout can fire while the write actually lands — show the TRUE state.
      load({ silent: true });
    } finally {
      setFsBusy(false);
    }
  };
  const cancelFsSync = () => { fsConfirm?.reject?.(new Error('cancelled')); setFsConfirm(null); setFsError(null); };
  // extra.handBack (QA 09-25 item 3) rides the write-back so the reason is kept.
  const fsAssign = useCallback((techId, extra = null) => {
    const tech = techId ? (meta?.technicians || []).find((t) => t.id === techId) : null;
    return requestFsSync(
      [{ field: 'Assignee', from: ticket?.assignedTech?.name || 'Unassigned', to: tech?.name || 'Unassigned' }],
      { assignedTechId: techId, ...(extra?.handBack ? { handBack: extra.handBack } : {}), ...(extra?.confirmFamilyParent ? { confirmFamilyParent: true } : {}), ...(extra?.confirmOnLeave ? { confirmOnLeave: true } : {}) },
    );
  }, [requestFsSync, meta?.technicians, ticket?.assignedTech?.name]);

  const conversation = useMemo(() => {
    const entries = (ticket?.thread || []).filter(isConversationEntry);
    return entries.sort((a, b) => new Date(b.occurredAt) - new Date(a.occurredAt)).slice(0, 8);
  }, [ticket?.thread]);

  // Peek parity with the History tab (TU-2): same per-viewer "hide machine
  // activity" preference, same kind chip; 15 most recent VISIBLE rows.
  // QA 11-05 #9: the same one-line rows as the Activity tab (right actor,
  // workflow runs), built by the same model.
  const hideMachine = useMemo(() => readHideMachinePreference(), []);
  const peekTechs = meta?.technicians;
  const peekHistory = useMemo(() => buildHistoryItems({
    activities: ticket?.activities || [],
    assignmentEpisodes: ticket?.assignmentEpisodes || [],
    pipelineRuns: ticket?.pipelineRuns || [],
    workflowRuns: ticket?.workflowRuns || [],
    thread: ticket?.thread || [],
    techNameById: new Map((peekTechs || []).map((t) => [t.id, t.name])),
    timeZone: listZone,
  }), [ticket?.activities, ticket?.assignmentEpisodes, ticket?.pipelineRuns, ticket?.workflowRuns, ticket?.thread, peekTechs, listZone]);
  const peekPhotoForName = useCallback((name) => (peekTechs || []).find((t) => t.photoUrl && String(t.name || '').trim().toLowerCase() === String(name || '').trim().toLowerCase())?.photoUrl || null, [peekTechs]);
  const machineHiddenCount = useMemo(() => (hideMachine ? countMachine(peekHistory) : 0), [peekHistory, hideMachine]);
  const activity = useMemo(() => (hideMachine ? peekHistory.filter((i) => !i.machine) : peekHistory).slice(0, 15), [peekHistory, hideMachine]);

  // ---- AI assignment: pending suggestion + live modal ----
  const [aiOpen, setAiOpen] = useState(false);
  const [aiDeciding, setAiDeciding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deleteTicket = async () => {
    if (!confirmDelete) { setConfirmDelete(true); return; }
    setDeleting(true);
    try {
      await ticketsAPI.remove(ticketId);
      onChanged?.();
      onClose?.();
    } catch { setDeleting(false); setConfirmDelete(false); }
  };
  const aiPending = (ticket?.pipelineRuns || []).find((r) => r.status === 'completed' && r.decision === 'pending_review') || null;
  const aiTop = (() => {
    const rec = aiPending?.recommendation;
    const list = Array.isArray(rec?.recommendations) ? rec.recommendations : Array.isArray(rec) ? rec : [];
    return list[0] || null;
  })();
  const aiSuggestionForPicker = canReview && aiPending && aiTop
    ? { runId: aiPending.id, state: 'suggested', techId: aiTop.techId ?? null, techName: aiTop.techName || null, score: typeof aiTop.score === 'number' ? aiTop.score : null }
    : null;
  const approveAi = async () => {
    if (!aiPending || aiDeciding) return;
    setAiDeciding(true);
    try {
      // QA 12-18 #4 (review round 2): a family parent asks the family question first.
      await familyAsk.guard((x) => assignmentAPI.decide(aiPending.id, { decision: 'approved', assignedTechId: aiTop?.techId || undefined, ...(x || {}) }));
      await load({ silent: true });
      onChanged?.();
    } catch (err) {
      if (err?.message !== 'cancelled') setError(err.response?.data?.message || err.message);
    }
    setAiDeciding(false);
  };

  const withTime = (node) => <TicketTimeProvider zones={zones}>{node}</TicketTimeProvider>;
  const fieldClass = 'tp-focus-ring w-full text-xs bg-card border border-input rounded-lg px-2 py-1.5 text-foreground/85 disabled:bg-muted/50 disabled:text-muted-foreground/75';

  return withTime(
    <aside
      className="fixed inset-y-0 right-0 z-40 max-w-[94vw] bg-card border-l border-border shadow-soft flex flex-col animate-slide-in-right"
      style={{ width: peekWidth ? `${peekWidth}px` : 'clamp(440px, 32vw, 760px)' }}
      aria-label="Ticket preview"
      role="complementary"
    >
      {/* Full-width train: drag the left edge to resize; the width is remembered. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the preview panel"
        title="Drag to resize · double-click to reset"
        onPointerDown={startPeekResize}
        onDoubleClick={() => { setPeekWidth(null); try { localStorage.removeItem(PEEK_WIDTH_KEY); } catch { /* no-op */ } }}
        className="absolute inset-y-0 left-0 z-10 hidden w-1.5 cursor-col-resize hover:bg-primary/40 active:bg-primary/60 md:block"
      />
      {/* Header */}
      <div className="p-3.5 border-b border-border/60 bg-muted/30">
        <div className="flex items-center gap-2 mb-1">
          {/* min-w-0 + overflow-hidden lets the chip cluster shrink; the action
              cluster is flex-shrink-0 so the close X can never be pushed out
              of the panel (QA 07-14 #9). */}
          <span className="flex items-center gap-2 min-w-0 overflow-hidden">
            <span className="font-mono text-xs font-bold text-muted-foreground whitespace-nowrap">{ticket?.displayRef || '…'}</span>
            {ticket && <OriginChip origin={ticket.origin} />}
            {ticket?.isExternal && <ExternalChip />}
            {ticket && <MirrorChip ticket={ticket} fsEnabled={fsOn} />}
            {ticket && <ProvenanceChip ticket={ticket} />}
          </span>
          <span className="ml-auto flex items-center gap-0.5 flex-shrink-0">
            {onStep && (
              <>
                <button
                  onClick={() => onStep(-1)}
                  disabled={!stepInfo || stepInfo.index <= 0}
                  aria-label="Previous ticket"
                  title="Previous ticket (↑)"
                  className="tp-focus-ring p-1.5 rounded-lg text-muted-foreground/75 hover:text-blue-700 dark:hover:text-blue-200 hover:bg-blue-50 dark:hover:bg-blue-500/15 disabled:opacity-30"
                >
                  <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                {stepInfo && (
                  <span className="text-[10px] text-muted-foreground/75 tabular-nums px-0.5 whitespace-nowrap">
                    {stepInfo.index + 1}/{stepInfo.total}
                  </span>
                )}
                <button
                  onClick={() => onStep(1)}
                  disabled={!stepInfo || stepInfo.index >= stepInfo.total - 1}
                  aria-label="Next ticket"
                  title="Next ticket (↓)"
                  className="tp-focus-ring p-1.5 rounded-lg text-muted-foreground/75 hover:text-blue-700 dark:hover:text-blue-200 hover:bg-blue-50 dark:hover:bg-blue-500/15 disabled:opacity-30"
                >
                  <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <span className="w-px h-4 bg-secondary mx-1" aria-hidden="true" />
              </>
            )}
            {isNative && canReview && (
              <button
                onClick={deleteTicket}
                onBlur={() => setConfirmDelete(false)}
                disabled={deleting}
                aria-label={confirmDelete ? 'Confirm delete' : 'Delete ticket'}
                title="Delete this Ticket Pulse ticket"
                className={`tp-focus-ring inline-flex items-center gap-1 px-1.5 py-1 rounded-lg text-[11px] font-semibold ${
                  confirmDelete ? 'bg-red-600 text-white hover:bg-red-700' : 'text-muted-foreground/75 hover:text-red-600 dark:hover:text-red-300 hover:bg-red-50 dark:hover:bg-red-500/15'
                }`}
              >
                {deleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
                {confirmDelete && 'Delete?'}
              </button>
            )}
            {fsUrl && (
              <a
                href={fsUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                aria-label="Open in FreshService (new tab)"
                title="Open in FreshService (new tab)"
                className="tp-focus-ring inline-flex items-center gap-1 px-1.5 py-1 rounded-lg text-[11px] font-semibold text-sky-600 dark:text-sky-300 hover:text-sky-700 dark:hover:text-sky-200 hover:bg-sky-50 dark:hover:bg-sky-500/15"
              >
                FS <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            )}
            <button
              onClick={openFullTicket}
              aria-label="Open full ticket"
              title="Open full ticket in Ticket Pulse"
              className="tp-focus-ring p-1.5 rounded-lg text-muted-foreground/75 hover:text-blue-700 dark:hover:text-blue-200 hover:bg-blue-50 dark:hover:bg-blue-500/15"
            >
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              onClick={onClose}
              aria-label="Close preview"
              className="tp-focus-ring p-1.5 rounded-lg text-muted-foreground/75 hover:text-muted-foreground hover:bg-muted"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </span>
        </div>
        {ticket && (
          <>
            <h2 className="text-sm font-bold text-foreground leading-snug line-clamp-2">{ticket.subject || '(no subject)'}</h2>
            {/* FreshService switch: imported / adopted — adopting happens on the full ticket page. */}
            {(!fsHold || ticket.mirrorState === 'adopted') && <FsProvenanceLine ticket={ticket} fsEnabled={fsOn} />}
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
              <StateChip state={ticket.stateChip} />
              <TypePill type={ticket.ticketType} full />
              <StatusPill status={ticket.status} tone={statusToneFromDefs(statusDefs, ticket.status)} />
              {ticket.handedOverTo && (
                <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground" data-testid="handed-over-marker">
                  <ArrowRightLeft className="h-3 w-3 text-primary" aria-hidden="true" /> {handedOverLabel(ticket)}
                </span>
              )}
              <PriorityDot priority={ticket.priority} withLabel />
              {(ticket.frDueBy && !ticket.firstPublicAgentReplyAt && !ticketTerminal && !['Deleted', 'Spam'].includes(ticket.status)) && <SlaChip value={ticket.frDueBy} paused={ticketSlaPaused} calendarAware={meta?.slaCalendarAware === true} />}
              {(ticket.tags || []).map((tag) => <TagChip key={tag.id} tag={tag} size="xs" />)}
              {(ticket.impact || ticket.urgency) && (
                <span className="text-[10px] text-muted-foreground/75">
                  {ticket.impact ? `Impact ${['Low', 'Medium', 'High'][ticket.impact - 1]}` : null}
                  {ticket.impact && ticket.urgency ? ' · ' : ''}
                  {ticket.urgency ? `Urgency ${['Low', 'Medium', 'High'][ticket.urgency - 1]}` : null}
                </span>
              )}
            </div>
            {ticket.mergedInto && (
              <p className="mt-1.5 rounded-lg bg-violet-50 dark:bg-violet-500/15 border border-violet-200 dark:border-violet-500/30 px-2 py-1 text-[11px] text-violet-800 dark:text-violet-200">
                Merged into <span className="font-mono font-bold">{ticket.mergedInto.displayRef}</span> — the conversation continues there.
              </p>
            )}
          </>
        )}
      </div>

      {/* Tabs */}
      <div role="tablist" aria-label="Preview sections" className="flex items-center gap-1 px-3.5 pt-2.5">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`tp-focus-ring px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
              tab === t.key ? 'bg-foreground text-background border-foreground' : 'bg-card text-muted-foreground border-border hover:border-input'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto settings-scrollbar p-3.5 space-y-3.5">
        {isLoading ? (
          <div className="py-10 text-center"><Activity className="w-6 h-6 animate-spin mx-auto text-blue-600 dark:text-blue-300" aria-label="Loading" /></div>
        ) : error ? (
          <p className="text-sm text-red-600 dark:text-red-300">{error}</p>
        ) : ticket && tab === 'details' ? (
          <>
            {/* Requester card: photo, role, contact, helpdesk history */}
            <div className="rounded-xl border border-border/60 bg-muted/35 p-3">
              <div className="flex items-start gap-3">
                {requesterIntegrationIdentity(ticket.requester) ? (
                  <IntegrationAvatar identity={requesterIntegrationIdentity(ticket.requester)} size="h-11 w-11" className="ring-2" />
                ) : requesterPhoto ? (
                  <img src={requesterPhoto} alt="" className="h-11 w-11 rounded-full object-cover ring-2 ring-card shadow-subtle flex-shrink-0" />
                ) : (
                  <PersonAvatar name={ticket.requester?.name} size="h-11 w-11" textSize="text-sm" />
                )}
                <div className="min-w-0 flex-1 text-xs space-y-0.5">
                  <p className="text-sm font-bold text-foreground truncate">
                    {ticket.requesterId
                      ? <Link to={`/requesters/${ticket.requesterId}`} className="tp-focus-ring rounded hover:text-primary hover:underline" title="Open this requester's page">{ticket.requester?.name || 'Unknown requester'}</Link>
                      : (ticket.requester?.name || 'Unknown requester')}
                  </p>
                  {(() => {
                    // QA 11-24 #1: title · department (job class, no level) · city — never the mixed string.
                    const place = ticketRequesterPlace(ticket);
                    const line = [...new Set([
                      ticket.requester?.entraJobTitle || ticket.requester?.jobTitle,
                      departmentOf(place, departmentMap),
                      cityOf(place, departmentMap),
                    ].filter(Boolean))].join(' · ');
                    return line ? <p className="text-muted-foreground truncate" title={line}>{line}</p> : null;
                  })()}
                  {ticket.requester?.email && (
                    <p className="flex items-center gap-1.5 text-muted-foreground/75 truncate">
                      <Mail className="w-3 h-3 flex-shrink-0" aria-hidden="true" />{ticket.requester.email}
                    </p>
                  )}
                  {(ticket.requester?.entraOfficeLocation || ticket.requester?.entraCity) && (
                    <p className="flex items-center gap-1.5 text-muted-foreground/75 truncate">
                      <MapPin className="w-3 h-3 flex-shrink-0" aria-hidden="true" />
                      {[...new Set([ticket.requester.entraOfficeLocation, ticket.requester.entraCity, ticket.requester.entraState].filter(Boolean))].join(' · ')}
                    </p>
                  )}
                  {(ticket.requester?.phone || ticket.requester?.mobile) && (
                    <p className="flex items-center gap-1.5 text-muted-foreground/75 truncate">
                      <Phone className="w-3 h-3 flex-shrink-0" aria-hidden="true" />
                      {[...new Set([ticket.requester.phone, ticket.requester.mobile].filter(Boolean))].join(' · ')}
                    </p>
                  )}
                </div>
              </div>
              {requesterStats && requesterStats.total > 0 && (
                <div className="mt-2.5 pt-2 border-t border-border/70 grid grid-cols-3 gap-1 text-center">
                  <span>
                    <span className="block text-sm font-bold text-foreground/85">{requesterStats.total}</span>
                    <span className="block text-[9px] font-semibold uppercase tracking-wide text-muted-foreground/75">Tickets ever</span>
                  </span>
                  <span>
                    <span className={`block text-sm font-bold ${requesterStats.open > 0 ? 'text-amber-600 dark:text-amber-300' : 'text-foreground/85'}`}>{requesterStats.open}</span>
                    <span className="block text-[9px] font-semibold uppercase tracking-wide text-muted-foreground/75">Open now</span>
                  </span>
                  <span>
                    <span className="block text-sm font-bold text-emerald-600 dark:text-emerald-300">{requesterStats.resolved}</span>
                    <span className="block text-[9px] font-semibold uppercase tracking-wide text-muted-foreground/75">Resolved</span>
                  </span>
                </div>
              )}
            </div>

            {ticket.isNoise && canWrite && (
              <div className="flex flex-wrap items-center gap-2 p-2 bg-violet-50 dark:bg-violet-500/15 border border-violet-200 dark:border-violet-500/30 rounded-lg text-[11px] text-violet-800 dark:text-violet-200">
                <VolumeX className="w-3.5 h-3.5 text-violet-500 flex-shrink-0" aria-hidden="true" />
                <span>Flagged as noise</span>
                <button
                  onClick={() => act('noise', () => ticketsAPI.setNoise(ticketId, { noise: false }))}
                  disabled={saving === 'noise'}
                  className="tp-focus-ring ml-auto inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold rounded-lg bg-card text-violet-700 dark:text-violet-200 border border-violet-300 dark:border-violet-500/40 hover:bg-violet-100 dark:hover:bg-violet-500/20 disabled:opacity-50"
                >
                  {saving === 'noise' ? <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" /> : null}
                  Not noise — restore
                </button>
              </div>
            )}

            {/* Quick edits */}
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/75 mb-0.5">Status</span>
                <select
                  value={ticket.status}
                  disabled={!canWrite || saving === 'status'}
                  onChange={(e) => act('status', () => ticketsAPI.setStatus(ticketId, e.target.value))}
                  className={fieldClass}
                  aria-label="Status"
                >
                  {statusOptions.map((s) => <option key={s} value={s}>{s}</option>)}
                  {!statusOptions.includes(ticket.status) && <option value={ticket.status}>{ticket.status}</option>}
                </select>
              </label>
              <label className="block">
                <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/75 mb-0.5">Priority</span>
                <select
                  value={ticket.priority}
                  disabled={!canWrite || saving === 'priority'}
                  onChange={(e) => act('priority', () => ticketsAPI.update(ticketId, { priority: Number(e.target.value) }))}
                  className={fieldClass}
                  aria-label="Priority"
                >
                  {[1, 2, 3, 4].map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
                </select>
              </label>
            </div>
            <div>
              <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/75 mb-0.5">Assignee</span>
              {(canWrite || fsEditable) ? (
                <AssigneePicker
                  handedOver={handedOverOf(ticket)}
                  ticketId={ticketId}
                  value={ticket.assignedTechId}
                  currentTech={ticket.assignedTech}
                  technicians={meta?.technicians || []}
                  ticketOrigin={ticket.origin}
                  assignFn={fsEditable ? fsAssign : undefined}
                  familyParent={ticket.familyParent || null}
                  showAi={canReview}
                  aiSuggestion={aiSuggestionForPicker}
                  onAiAssign={canReview ? () => setAiOpen(true) : null}
                  categoryLabel={[ticketCategoryLabels(ticket).category, ticketCategoryLabels(ticket).subcategory].filter(Boolean).join(' / ') || null}
                  onAssigned={() => { load({ silent: true }); onChanged?.(); }}
                  handOverTeams={pickerHandOverTeams}
                  onHandOver={setHandOverTeam}
                  hideOtherTeams={handOverHidesOtherTeams(meta)}
                />
              ) : (
                <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-muted/50 border border-border/60">
                  <PersonAvatar name={ticket.assignedTech?.name} photoUrl={ticket.assignedTech?.photoUrl} size="h-6 w-6" />
                  <span className="text-sm text-muted-foreground truncate">{ticket.assignedTech?.name || 'Unassigned'}</span>
                </div>
              )}
              <EscalationNote activities={ticket.activities} className="mt-1" />
              {canSeeAi && aiPending && aiTop && !ticket.assignedTechId && (
                <div
                  className="mt-1.5 rounded-lg border border-indigo-200 dark:border-indigo-500/30 bg-gradient-to-r from-indigo-50 dark:from-indigo-500/15 to-violet-50/60 dark:to-violet-500/10 p-2"
                  title={canReview ? undefined : 'AI suggestion — waiting on a reviewer’s approval'}
                >
                  <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-indigo-500 mb-1">
                    <Sparkles className="w-3 h-3" aria-hidden="true" /> AI suggests
                  </p>
                  <div className="flex items-center gap-2 min-w-0">
                    <PersonAvatar
                      name={aiTop.techName || '?'}
                      photoUrl={(meta?.technicians || []).find((t) => t.id === aiTop.techId)?.photoUrl}
                      size="h-6 w-6"
                    />
                    <span className="text-xs font-semibold text-foreground truncate flex-1">{aiTop.techName || 'Unknown'}</span>
                    {typeof aiTop.score === 'number' && (
                      <span className="text-[10px] text-indigo-500 font-medium whitespace-nowrap">{Math.round(aiTop.score * 100)}%</span>
                    )}
                  </div>
                  {canReview ? (
                    <div className="mt-1.5 flex items-center gap-1.5">
                      <button
                        onClick={approveAi}
                        disabled={aiDeciding}
                        className="tp-focus-ring flex-1 px-2 py-1 rounded-md bg-indigo-600 text-white text-[11px] font-semibold hover:bg-indigo-700 disabled:opacity-60"
                      >
                        {aiDeciding ? 'Approving…' : 'Approve'}
                      </button>
                      <button
                        onClick={() => setAiOpen(true)}
                        className="tp-focus-ring px-2 py-1 rounded-md border border-indigo-200 dark:border-indigo-500/30 text-indigo-700 dark:text-indigo-200 text-[11px] font-medium hover:bg-indigo-100/60 dark:hover:bg-indigo-500/15"
                      >
                        Review…
                      </button>
                    </div>
                  ) : (
                    /* Read/act split (QA 08-19 #2): members see the pick; only
                       reviewers get Approve/Review (the decide endpoint 403s). */
                    <p className="mt-1.5 text-[10px] font-medium text-indigo-500">
                      Waiting on a reviewer&rsquo;s approval.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Description — full rich rendering, same sanitizer as the detail page */}
            {(ticket.descriptionText || ticket.description) && (
              <div>
                <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/75 mb-1">Description</span>
                {/* Who else received the original email (QA 08-05 #3) */}
                <RecipientsLine to={ticket.toEmails} cc={ticket.ccEmails} ticketId={ticket.id} compact className="mb-1" />
                <div className="rounded-lg border border-border/60 bg-card p-2.5 max-h-64 overflow-y-auto settings-scrollbar">
                  {looksLikeHtml(ticket.description) ? (
                    <TicketHtml html={ticket.description} ticketId={ticketId} className="!text-xs" />
                  ) : (
                    <LinkedText className="text-xs text-muted-foreground" text={(ticket.descriptionText || ticket.description || '').replace(/\n{3,}/g, '\n\n').trim()} />
                  )}
                </div>
              </div>
            )}

            {/* Pinned workflow field cards — compact chips-only row (Phase 1) */}
            <PinnedCardChipsRow cards={ticket.pinnedCards || []} currentValues={ticket.customFields || {}} />

            {/* Ticket details */}
            <div>
              <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/75 mb-1">Details</span>
              <dl className="rounded-lg border border-border/60 divide-y divide-border/60 text-xs">
                <div className="flex items-center gap-2 px-2.5 py-1.5">
                  <dt className="flex items-center gap-1.5 text-muted-foreground/75 w-24 flex-shrink-0"><CalendarDays className="w-3 h-3" aria-hidden="true" />Created</dt>
                  <dd className="text-muted-foreground truncate" title={tt.title(ticket.createdAt)}>
                    {/* QA 11-05 #7: Pacific weekday date, then its age once (it read "Oct 20, 9:14 AM · Oct 20"). */}
                    <span className="font-medium text-foreground">{tt.when(ticket.createdAt)}</span>
                    <span className="text-muted-foreground/75"> · {agoWords(ticket.createdAt)}</span>
                  </dd>
                </div>
                {ticket.frDueBy && !['Deleted', 'Spam'].includes(ticket.status) && (
                  <div className="flex items-center gap-2 px-2.5 py-1.5">
                    <dt className="text-muted-foreground/75 w-24 flex-shrink-0 pl-[18px]">First response</dt>
                    <dd className="flex items-center gap-1.5 min-w-0">
                      <span className="text-muted-foreground" title={`${tt.title(ticket.frDueBy)}${isNative ? '' : ' — FreshService owns this date'}`}>{tt.dayTime(ticket.frDueBy)}</span>
                      <SlaTargetChip target={ticket.frDueBy} metAt={ticket.firstPublicAgentReplyAt} status={ticket.status} terminal={ticketTerminal} paused={ticketSlaPaused} calendarAware={meta?.slaCalendarAware === true} kind="response" className="!px-1.5 !text-[10px]" />
                      {canWrite && (
                        <button
                          onClick={openFullTicket}
                          aria-label="Edit first response due date on the full ticket"
                          title="Edit due date on the full ticket"
                          className="tp-focus-ring rounded p-0.5 text-muted-foreground/50 hover:bg-muted hover:text-muted-foreground"
                        >
                          <Pencil className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                    </dd>
                  </div>
                )}
                {/* The pencil deep-links into the full ticket, where the due
                    editor lives (QA 08-04 #13) — no inline editing in the peek.
                    TP-born tickets without a clock still get the row so the
                    affordance is discoverable. */}
                {(ticket.dueBy || canWrite) && !['Deleted', 'Spam'].includes(ticket.status) && (
                  <div className="flex items-center gap-2 px-2.5 py-1.5">
                    <dt className="text-muted-foreground/75 w-24 flex-shrink-0 pl-[18px]">Resolution</dt>
                    <dd className="flex items-center gap-1.5 min-w-0">
                      {ticket.dueBy ? (
                        <>
                          <span className="text-muted-foreground" title={`${tt.title(ticket.dueBy)}${isNative ? '' : ' — FreshService owns this date'}`}>{tt.dayTime(ticket.dueBy)}</span>
                          <SlaTargetChip target={ticket.dueBy} metAt={ticket.resolvedAt || ticket.closedAt} status={ticket.status} terminal={ticketTerminal} paused={ticketSlaPaused} calendarAware={meta?.slaCalendarAware === true} kind="resolution" className="!px-1.5 !text-[10px]" />
                        </>
                      ) : (
                        <span className="text-muted-foreground/50">Not set</span>
                      )}
                      {canWrite && (
                        <button
                          onClick={openFullTicket}
                          aria-label="Edit resolution due date on the full ticket"
                          title="Edit due date on the full ticket"
                          className="tp-focus-ring rounded p-0.5 text-muted-foreground/50 hover:bg-muted hover:text-muted-foreground"
                        >
                          <Pencil className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                    </dd>
                  </div>
                )}
                <div className="flex items-center gap-2 px-2.5 py-1.5">
                  <dt className="flex items-center gap-1.5 text-muted-foreground/75 w-24 flex-shrink-0"><Inbox className="w-3 h-3" aria-hidden="true" />Category</dt>
                  <dd className="text-muted-foreground truncate" title={[ticketCategoryLabels(ticket).category, ticketCategoryLabels(ticket).subcategory].filter(Boolean).join(' / ') || undefined}>
                    {ticketCategoryLabels(ticket).category || 'Uncategorized'}
                    {ticketCategoryLabels(ticket).subcategory && <span className="text-muted-foreground/75"> / {ticketCategoryLabels(ticket).subcategory}</span>}
                  </dd>
                </div>
                {/* Featured custom field (Phase 2) — same line the queue chip shows */}
                {featuredDef && featuredValue !== null && featuredValue !== undefined && featuredValue !== '' && (
                  <div className="flex items-center gap-2 px-2.5 py-1.5" data-testid="peek-featured-field">
                    <dt className="text-muted-foreground/75 w-24 flex-shrink-0 pl-[18px] truncate" title={featuredDef.label}>{featuredDef.label}</dt>
                    <dd className="text-muted-foreground truncate" title={String(featuredValue)}>
                      {typeof featuredValue === 'boolean' ? (featuredValue ? 'Yes' : 'No') : String(featuredValue)}
                    </dd>
                  </div>
                )}
                {(() => {
                  // Internal (TP-native) groups too (FR 08-07 #2): a ticket sits
                  // in EITHER an FS group (groupId) OR an internal group
                  // (internalGroup relation / internalGroupId via meta lookup).
                  const groupName = ticket.internalGroup?.name
                    || (ticket.internalGroupId
                      && ((meta?.groups || []).find((g) => g.origin === 'local' && String(g.id) === String(ticket.internalGroupId)) || {}).name)
                    || (ticket.groupId
                      && ((meta?.groups || []).find((g) => String(g.freshserviceId) === String(ticket.groupId)) || {}).name)
                    || null;
                  return groupName ? (
                    <div className="flex items-center gap-2 px-2.5 py-1.5">
                      <dt className="text-muted-foreground/75 w-24 flex-shrink-0 pl-[18px]">Group</dt>
                      <dd className="text-muted-foreground truncate">{groupName}</dd>
                    </div>
                  ) : null;
                })()}
                {ticket.source != null && (meta?.sources || []).some((s) => s.value === ticket.source) && (
                  <div className="flex items-center gap-2 px-2.5 py-1.5">
                    <dt className="text-muted-foreground/75 w-24 flex-shrink-0 pl-[18px]">Source</dt>
                    <dd className="text-muted-foreground truncate">{(meta.sources.find((s) => s.value === ticket.source) || {}).label}</dd>
                  </div>
                )}
                {canReview && (() => {
                  const runs = ticket.pipelineRuns || [];
                  // Lead with the latest DECIDED run — a queued follow-up must
                  // not hide a completed assessment (the after-hours case).
                  const lead = runs.find((r) => r.status !== 'queued') || runs[0] || null;
                  const queuedToo = Boolean(lead && lead.status !== 'queued' && runs.some((r) => r.status === 'queued'));
                  return (
                    <div className="flex items-center gap-2 px-2.5 py-1.5">
                      <dt className="flex items-center gap-1.5 text-muted-foreground/75 w-24 flex-shrink-0"><Sparkles className="w-3 h-3 text-indigo-400" aria-hidden="true" />AI runs</dt>
                      <dd className="min-w-0 truncate">
                        {lead ? (
                          <Link
                            // QA 12-08 #5: Assignment Review is admin-only; a reviewer opens the read-only run view.
                            to={wsRole === 'admin' ? `/assignments/history/${lead.id}` : `/tickets/${ticket.id}/ai-run/${lead.id}`}
                            className="tp-focus-ring inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-300 hover:underline rounded"
                            title={`via ${pipelineTriggerLabel(lead.triggerSource)}`}
                          >
                            <Bot className="w-3 h-3 flex-shrink-0" aria-hidden="true" />
                            {pipelineRunLabel(lead)}
                            <span className="text-muted-foreground/75"> · {tt.ago(lead.decidedAt || lead.createdAt)}</span>
                            {queuedToo && <span className="text-amber-600 dark:text-amber-300"> · +1 queued</span>}
                            {runs.length > 1 && !queuedToo && <span className="text-muted-foreground/75"> · {runs.length} runs</span>}
                          </Link>
                        ) : (
                          <button
                            onClick={() => setAiOpen(true)}
                            className="tp-focus-ring inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-300 hover:underline rounded"
                            title="Run the assignment pipeline and watch it live"
                          >
                            <Sparkles className="w-3 h-3" aria-hidden="true" /> no run yet — run now
                          </button>
                        )}
                      </dd>
                    </div>
                  );
                })()}
              </dl>
            </div>
          </>
        ) : ticket && tab === 'conversation' ? (
          conversation.length === 0 ? (
            <p className="text-xs text-muted-foreground/75 text-center py-6">No conversation yet.</p>
          ) : (
            <ul className="space-y-2.5">
              {conversation.map((e) => (
                <li key={e.id} className={`rounded-lg border p-2.5 ${e.eventType === 'handover' ? 'bg-card border-primary/40' : e.eventType === 'forward' ? 'bg-violet-50/60 dark:bg-violet-500/10 border-violet-200 dark:border-violet-500/30' : e.isPrivate ? 'bg-amber-50/70 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30' : (e.incoming || e.authorType === 'requester') ? 'bg-indigo-50/60 dark:bg-indigo-500/10 border-indigo-100 dark:border-indigo-500/20' : 'bg-card border-border'}`}>
                  <div className="flex items-center gap-1.5 mb-1">
                    <span className="text-xs font-semibold text-foreground/85 truncate">{e.actorName || (e.isPrivate ? 'Ticket Pulse' : 'Unknown')}</span>
                    {e.eventType === 'handover'
                      ? <ArrowRightLeft className="w-2.5 h-2.5 text-primary" aria-label="Handed over" />
                      : e.eventType === 'forward'
                        ? <Forward className="w-2.5 h-2.5 text-violet-600 dark:text-violet-300" aria-label="Forwarded" />
                        : e.isPrivate
                          ? <Lock className="w-2.5 h-2.5 text-amber-600 dark:text-amber-300" aria-label="Internal note" />
                          : <Mail className="w-2.5 h-2.5 text-blue-500" aria-label="Public reply" />}
                    <span className="ml-auto flex items-center gap-1 whitespace-nowrap">
                      {e.editedAt && (
                        <span
                          className="text-[9px] font-medium text-muted-foreground/75 bg-muted/80 border border-border rounded-full px-1 py-px"
                          title={`Edited ${e.editedBy ? `by ${e.editedBy} · ` : ''}${tt.title(e.editedAt)}`}
                        >
                          edited
                        </span>
                      )}
                      <span className="text-[10px] text-muted-foreground/75">{tt.ago(e.occurredAt)}</span>
                    </span>
                  </div>
                  {e.bodyHtml && looksLikeHtml(e.bodyHtml) ? (
                    <div className="max-h-44 overflow-y-auto settings-scrollbar">
                      <TicketHtml html={e.bodyHtml} ticketId={ticketId} className="!text-xs" />
                    </div>
                  ) : (
                    <LinkedText className="text-xs text-muted-foreground max-h-44 overflow-y-auto settings-scrollbar" text={String(e.bodyText || e.content || '').replace(/\n{2,}/g, '\n').trim()} />
                  )}
                </li>
              ))}
            </ul>
          )
        ) : ticket && tab === 'activity' ? (
          activity.length === 0 ? (
            <p className="text-xs text-muted-foreground/75 text-center py-6">
              {machineHiddenCount > 0 ? `${machineHiddenCount} machine ${machineHiddenCount === 1 ? 'event' : 'events'} hidden — open the ticket to see them.` : 'No activity recorded.'}
            </p>
          ) : (
            <>
              {machineHiddenCount > 0 && (
                <p className="text-[10px] text-muted-foreground/75 mb-1.5" data-testid="peek-machine-hidden">
                  {machineHiddenCount} machine {machineHiddenCount === 1 ? 'event' : 'events'} hidden
                </p>
              )}
              <div className="-mx-1.5">
                {activity.map((item) => (
                  <HistoryRow
                    key={item.key}
                    item={item}
                    compact
                    statusTone={(status) => statusToneFromDefs(statusDefs, status)}
                    photoForName={peekPhotoForName}
                  />
                ))}
              </div>
            </>
          )
        ) : null}
      </div>

      {familyAsk.dialog}
      {/* Footer actions */}
      {ticket && (
        <div className="p-3 border-t border-border/60 flex items-center gap-2">
          {canPickUp && (
            <button
              onClick={() => {
                if (!confirmPickup) { setConfirmPickup(true); return; }
                setConfirmPickup(false);
                pickUpNow();
              }}
              onBlur={() => setConfirmPickup(false)}
              disabled={saving === 'pickup'}
              data-testid="peek-assign-to-me"
              className={`tp-focus-ring inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg border ${
                confirmPickup ? 'bg-blue-600 text-white border-blue-600' : 'bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200 border-blue-200 dark:border-blue-500/30 hover:bg-blue-100 dark:hover:bg-blue-500/20'
              }`}
            >
              {saving === 'pickup' ? <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" /> : <UserPlus className="w-3 h-3" aria-hidden="true" />}
              {confirmPickup ? 'Confirm?' : 'Assign to me'}
            </button>
          )}
          {canWrite && !ticketTerminal && (
            <button
              onClick={() => act('resolve', () => ticketsAPI.setStatus(ticketId, 'Resolved'))}
              disabled={saving === 'resolve'}
              className="tp-focus-ring inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-500/30 hover:bg-emerald-100 dark:hover:bg-emerald-500/20"
            >
              {saving === 'resolve' ? <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" /> : <Check className="w-3 h-3" aria-hidden="true" />}
              Resolve
            </button>
          )}
          <button
            onClick={openFullTicket}
            className="tp-focus-ring ml-auto px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-primary text-primary-foreground hover:bg-blue-700"
          >
            Open full ticket
          </button>
        </div>
      )}

      {aiOpen && ticket && (
        <AiAssignModal
          ticket={ticket}
          onClose={() => setAiOpen(false)}
          onDone={() => { load({ silent: true }); onChanged?.(); }}
        />
      )}

      {fsConfirm && ticket && (
        <FsSyncConfirm
          fsRef={String(ticket.freshserviceTicketId)}
          changes={fsConfirm.changes}
          busy={fsBusy}
          error={fsError}
          onConfirm={runFsSync}
          onCancel={cancelFsSync}
        />
      )}
      {handOverTeam && ticket && (
        <HandOverDialog
          ticketId={ticketId}
          ticket={ticket}
          team={handOverTeam}
          onClose={() => setHandOverTeam(null)}
          onDone={(result) => {
            setHandOverTeam(null);
            if (result?.partial && result.message) setError(result.message);
            load({ silent: true });
            onChanged?.();
          }}
        />
      )}
    </aside>,
  );
}
