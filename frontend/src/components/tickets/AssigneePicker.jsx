import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRightLeft, Check, ChevronDown, Loader2, Search, Sparkles, UserRound, X } from 'lucide-react';
import { AgentFirstName, PersonAvatar, UnassignedBadge } from './ticketUi';
import { OverridePromptToast, useOverridePrompt } from './OverridePrompt';
import HandBackReasonDialog from './HandBackReasonDialog';
import AwayAssignConfirm from './AwayAssignConfirm';
import { awayTag, dayLabel } from '../../utils/away';
import { assignmentAPI, ticketsAPI } from '../../services/api';
import { useCurrentIdentity } from '../../utils/currentIdentity';
import { asksChangeReason, isNoReasonCode, isSignedInAs, splitTeams } from '../../utils/handBack';
import { offersHandOver, visibleOtherTeams } from '../../utils/handOver';
import { hasFreshServiceMembers, pickableFor } from '../../utils/localMembers';
import HandedOverAssignee from './HandedOverAssignee';
import { familyConfirmText, needsFamilyConfirm, useFamilyParentConfirm } from './FamilyParentConfirm';

/**
 * Rich assignee dropdown shared by the queue rows, peek drawer, and detail
 * sidebar: avatars everywhere, type-to-filter, an attention-grabbing
 * unassigned state, and an "AI assign" action. When the parent provides
 * `onAiAssign`, that opens the live pipeline modal (watch the run, approve
 * inline); otherwise it falls back to the fire-and-forget triage trigger.
 * A pending pipeline suggestion (`aiSuggestion`) renders as a first-class
 * section with one-click Approve, so review-mode recommendations are
 * actionable right where assignment happens.
 */
/**
 * Dec 2026: a ticket handed over to another team shows that team, locked,
 * instead of the picker (`handedOver` = handedOverOf(ticket)). Reopening the
 * ticket clears the hand-over; the server refuses an assign meanwhile.
 */
export default function AssigneePicker({ handedOver = null, ...props }) {
  if (handedOver?.to) {
    return (
      <HandedOverAssignee
        team={handedOver.to}
        at={handedOver.at}
        by={handedOver.by}
        technicians={props.technicians}
        size={props.size === 'sm' ? 'sm' : 'md'}
      />
    );
  }
  return <AssigneePickerControl {...props} />;
}

function AssigneePickerControl({
  ticketId,
  value = null, // assignedTechId | null
  technicians = [],
  onAssigned, // called after a successful change (or AI trigger)
  assignFn = null, // override the write (e.g. FS write-back with confirmation)
  disabled = false,
  size = 'md', // 'sm' (queue rows) | 'md' (panels)
  showAi = true,
  align = 'left',
  onAiAssign = null, // open the live AI-assignment modal instead of blind-queueing
  aiSuggestion = null, // { runId, state: 'suggested'|'analyzing'|'queued', techId, techName, score }
  ticketOrigin = null, // 'ticketpulse' | 'freshservice' — hides local agents on FS-born tickets
  currentTech = null, // the ticket's own assignee object {id,name,photoUrl,isActive,origin} — used when the assignee isn't in the active team list (deactivated / FS-only agents)
  askHandBack = true, // false = changing the assignee never asks why (forms that aren't a real ticket yet)
  onOverride = null, // (res, ticketId, techId) => void: the parent asks "why?" (a queue row can unmount right after the save)
  categoryLabel = null, // "Networking / VPN" — sharpens the Escalate hint in the reason dialog
  attention = false, // Focus view: an empty owner reads amber "Unassigned" (UnassignedBadge variant)
  // DS hand-over (Nov 2026): teams the ticket can be handed over to, from
  // meta.teamForwards (handover && showInAssignee). A row opens the caller's
  // hand-over dialog (`onHandOver(team)`); it never assigns anyone.
  handOverTeams = [],
  onHandOver = null,
  // QA 11-30: hide the assignable-only "Other teams" people (the current
  // assignee keeps their row). true/false from the caller's workspace
  // (handOverHidesOtherTeams(meta)); null = whenever this picker shows a
  // hand-over row.
  hideOtherTeams = null,
  // QA 12-18 #4: { kind, personName, ownerTechId, ownerName } when this ticket
  // is a family parent — moving it away from the owner asks first.
  familyParent = null,
}) {
  const [open, setOpen] = useState(false);
  const family = useFamilyParentConfirm();
  const familyOkRef = useRef(false);
  const awayOkRef = useRef(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [aiState, setAiState] = useState(null); // 'queued' | null
  // Correction feedback loop: the manual pick overrode a completed AI decision
  // — ask (one click, skippable) why, so the assignment LLM can learn.
  const overridePrompt = useOverridePrompt();
  const [selectedAiTechId, setSelectedAiTechId] = useState(null); // which AI candidate is picked for Approve
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const inputRef = useRef(null);
  // The panel renders in a body portal (fixed), so queue-row overflow-hidden
  // cards can't clip it — position is computed from the trigger rect.
  const [panelPos, setPanelPos] = useState(null); // { left, top } | { left, bottom }

  // Prefer the active-team match; fall back to the ticket's own assignee object
  // so an assignee who's deactivated in Ticket Pulse (but still active in
  // FreshService — e.g. an external group we triage for) still renders by name
  // instead of collapsing to "unassigned" or an AI suggestion.
  const activeMatch = technicians.find((t) => t.id === value) || null;
  const current = activeMatch || (value != null ? currentTech : null);
  // The assignee exists but isn't an assignable active member: show them, tag
  // as read-only (they can only be (re)assigned in FreshService).
  const currentReadOnly = Boolean(current) && !activeMatch;
  // Hand-back reason (QA 09-25 item 3): clearing the current assignee asks why.
  // QA 10-16 item 1: so does moving it to another person — the same dialog.
  const me = useCurrentIdentity();
  const [handBack, setHandBack] = useState(null); // null | { mode: 'unassign'|'reassign', toId?, toName?, error }
  const [handBackBusy, setHandBackBusy] = useState(false);
  // 31 Oct 2026 (Vahid): picking someone who is off asks first ({ techId, tech }).
  const [awayAsk, setAwayAsk] = useState(null);
  const selfHandBack = isSignedInAs(me, current);

  const placePanel = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const PANEL_W = 256; // w-64
    const left = align === 'right' ? Math.max(8, rect.right - PANEL_W) : Math.min(rect.left, window.innerWidth - PANEL_W - 8);
    const spaceBelow = window.innerHeight - rect.bottom;
    // Flip upward when the trigger sits low (bottom rows) — the panel can
    // reach ~480px with the AI section.
    if (spaceBelow < 420 && rect.top > spaceBelow) {
      setPanelPos({ left, bottom: window.innerHeight - rect.top + 4 });
    } else {
      setPanelPos({ left, top: rect.bottom + 4 });
    }
  };

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => {
      if (rootRef.current?.contains(e.target) || panelRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    // Escape closes and hands focus back to the trigger (the typed text goes
    // with the panel: it is cleared on close).
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); triggerRef.current?.focus(); } };
    const onMove = () => placePanel();
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    // preventScroll: focusing must not scroll clipped ancestors (queue card).
    // Only auto-focus on fine pointers (mouse) — on touch it pops the on-screen
    // keyboard the moment the picker opens, which feels crude. Touch users tap
    // the search field when they actually want it.
    if (window.matchMedia?.('(pointer: fine)')?.matches) {
      setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
    }
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useLayoutEffect(() => { if (open) placePanel(); /* eslint-disable-line react-hooks/exhaustive-deps */ }, [open]);

  useEffect(() => { if (!open) { setQuery(''); setPanelPos(null); } }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    // Local agents have no FreshService licence, so they are left out on
    // FS-born tickets (the server refuses them too) while FreshService is used.
    let list = pickableFor(technicians, ticketOrigin);
    if (q) list = list.filter((t) => t.name.toLowerCase().includes(q));
    return list;
  }, [technicians, query, ticketOrigin]);
  const hidesOthers = hideOtherTeams ?? offersHandOver(handOverTeams, onHandOver);
  const { team: teamList, others: otherTeams } = useMemo(() => {
    const split = splitTeams(filtered);
    return { team: split.team, others: visibleOtherTeams(split.others, { hide: hidesOthers, currentId: value }) };
  }, [filtered, hidesOthers, value]);
  const people = useMemo(() => [...teamList, ...otherTeams], [teamList, otherTeams]);
  // Hand-over rows follow the other teams' people (typing filters them by name too).
  const handOvers = useMemo(() => {
    if (typeof onHandOver !== 'function' || !Array.isArray(handOverTeams)) return [];
    const q = query.trim().toLowerCase();
    return handOverTeams.filter((t) => t && t.id != null && t.label && (!q || String(t.label).toLowerCase().includes(q)));
  }, [handOverTeams, onHandOver, query]);

  // Keyboard (QA 11-05 #10, ARIA 1.2 combobox): focus stays in the search box
  // and aria-activedescendant points at the active row — Unassigned, the
  // people, then Let AI assign. Typing makes the first match active, so
  // "soh" + Enter assigns; with no text the current assignee starts active.
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = (key) => `${baseId}-opt-${key}`;
  const [activeIndex, setActiveIndex] = useState(-1);
  const optionKeys = ['unassigned', ...people.map((t) => `t${t.id}`), ...handOvers.map((t) => `h${t.id}`), ...(showAi ? ['ai'] : [])];
  const activeKey = optionKeys[activeIndex] || null;
  useEffect(() => {
    if (!open) { setActiveIndex(-1); return; }
    if (query.trim()) { setActiveIndex(people.length ? 1 : -1); return; }
    const at = value == null ? -1 : people.findIndex((t) => t.id === value);
    setActiveIndex(at >= 0 ? at + 1 : 0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query]);
  useEffect(() => {
    if (!activeKey) return;
    const el = typeof document !== 'undefined' ? document.getElementById(optionId(activeKey)) : null;
    el?.scrollIntoView?.({ block: 'nearest' });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey]);

  const rawWrite = (techId, extra) => {
    if (assignFn) return extra ? assignFn(techId, extra) : assignFn(techId);
    return extra ? ticketsAPI.assign(ticketId, techId, extra) : ticketsAPI.assign(ticketId, techId);
  };
  // A confirmed family-parent move says so; a refusal the picker did not see
  // coming (no familyParent on the row) asks then and retries once.
  const write = (techId, extra) => {
    let base = familyOkRef.current ? { ...(extra || {}), confirmFamilyParent: true } : extra;
    // QA 12-21: "Assign anyway" on the away question also answers the server's on-leave question.
    // Clearing (null) never asks and never carries it (CI 12-21: null === null matched the unset ref).
    if (techId != null && awayOkRef.current != null && awayOkRef.current === techId) base = { ...(base || {}), confirmOnLeave: true };
    return family.guard((x) => rawWrite(techId, x), base);
  };
  // QA 12-18 #4: a family parent moving away from its owner asks first. True =
  // asked (the pick continues from `then` when confirmed); false = go on now.
  const askFamilyFirst = (target, then) => {
    familyOkRef.current = false;
    if (ticketId == null || !needsFamilyConfirm(familyParent, value, target)) return false;
    setOpen(false);
    family.confirm(familyConfirmText(familyParent)).then((ok) => {
      if (!ok) return;
      familyOkRef.current = true;
      then();
    });
    return true;
  };

  // "Unassigned" with someone on the ticket → ask why first.
  // No real ticket yet (the split form passes ticketId null) or the caller
  // opted out → nothing to hand back, just clear the pick.
  const pickUnassigned = (familyAsked = false) => {
    if (!familyAsked && askFamilyFirst(null, () => pickUnassigned(true))) return;
    if (value == null || ticketId == null || !askHandBack) { assign(null, { familyAsked: true }); return; }
    setOpen(false);
    setHandBack({ mode: 'unassign', error: null });
  };

  const submitHandBack = async (reason) => {
    if (handBackBusy || !handBack) return;
    const ctx = handBack;
    const target = ctx.mode === 'reassign' ? ctx.toId : null;
    setHandBackBusy(true);
    // Close first: an FS-born ticket shows its own FreshService confirmation next.
    setHandBack(null);
    setBusy(true);
    try {
      // The reason rides the write; on a move over an AI pick the server also
      // files it for the AI's correction loop — nobody is asked twice.
      const res = await write(target, { handBack: reason });
      // Skipped on a move away from an AI pick: the server has no reason to
      // file, so the old "why the override?" prompt still asks (the AI's
      // correction loop must not lose the move).
      if (target != null && isNoReasonCode(reason?.code)) {
        if (onOverride) onOverride(res, ticketId, target);
        else overridePrompt.maybePrompt(res, ticketId, target);
      }
      onAssigned?.(target);
    } catch (err) {
      // A cancelled FS confirmation ends quietly; a refusal reopens with the message.
      if (err?.message !== 'cancelled') {
        setHandBack({ ...ctx, error: err?.response?.data?.message || err?.message || (target ? 'Could not reassign' : 'Could not unassign') });
      }
    }
    setBusy(false);
    setHandBackBusy(false);
  };

  const assign = (techId, { familyAsked = false } = {}) => {
    if (busy) return;
    if (!familyAsked && askFamilyFirst(techId, () => assign(techId, { familyAsked: true }))) return;
    const toTech = technicians.find((t) => t.id === techId) || null;
    if (toTech?.away && techId !== value) {
      setOpen(false);
      setAwayAsk({ techId, tech: toTech });
      return;
    }
    assignNow(techId);
  };

  const assignNow = async (techId) => {
    if (busy) return;
    // QA 10-16 item 1: a change from one person to another asks the same
    // question as an unassign (not a first assignment, not picking it up yourself).
    const toTech = technicians.find((t) => t.id === techId) || null;
    if (askHandBack && ticketId != null && asksChangeReason({ fromId: value, toId: techId, toTech, me })) {
      setOpen(false);
      setHandBack({ mode: 'reassign', toId: techId, toName: toTech?.name || null, error: null });
      return;
    }
    setBusy(true);
    try {
      const res = await write(techId);
      setOpen(false);
      // The interceptor unwraps to the {success, data} envelope; the assign
      // payload flags manual picks that override a completed AI decision.
      // (Both write paths carry it: native assign AND the FS write-back.)
      if (onOverride) onOverride(res, ticketId, techId);
      else overridePrompt.maybePrompt(res, ticketId, techId);
      onAssigned?.(techId);
    } catch { /* cancelled or failed — the silent refresh shows the true state */ }
    setBusy(false);
  };

  const aiAssign = async () => {
    if (busy) return;
    if (onAiAssign) { setOpen(false); onAiAssign(); return; }
    setBusy(true);
    try {
      await ticketsAPI.triage(ticketId);
      setAiState('queued');
      setTimeout(() => { setAiState(null); setOpen(false); }, 1800);
      onAssigned?.(value);
    } catch { /* non-fatal */ }
    setBusy(false);
  };

  // Ranked AI candidates (top few) for the quick-assign card — falls back to the
  // single top suggestion for older payloads without the candidates array.
  const aiCandidates = useMemo(() => {
    if (aiSuggestion?.state !== 'suggested') return [];
    if (Array.isArray(aiSuggestion.candidates) && aiSuggestion.candidates.length) {
      return aiSuggestion.candidates.filter((c) => c.techId != null);
    }
    return aiSuggestion.techId != null
      ? [{ techId: aiSuggestion.techId, techName: aiSuggestion.techName, score: aiSuggestion.score }]
      : [];
  }, [aiSuggestion]);

  // Default the selection to the top pick whenever the suggestion (or open) changes.
  useEffect(() => {
    setSelectedAiTechId(aiCandidates[0]?.techId ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiSuggestion?.runId, open]);

  const approveSuggestion = async (techId) => {
    const chosen = techId ?? selectedAiTechId ?? aiSuggestion?.techId;
    if (busy || !aiSuggestion?.runId || !chosen) return;
    setBusy(true);
    try {
      // QA 12-18 #4 (review round 2): approving a pick on a family parent asks the family question first.
      await family.guard((x) => assignmentAPI.decide(aiSuggestion.runId, { decision: 'approved', assignedTechId: chosen, ...(x || {}) }));
      setOpen(false);
      onAssigned?.(chosen ?? value);
    } catch { /* cancelled, or a stale suggestion — the refresh shows the true state */ }
    setBusy(false);
  };

  // Dismiss the AI proposal without assigning — the ticket stays unassigned and
  // drops out of the "Awaiting AI approval" worklist.
  const rejectSuggestion = async () => {
    if (busy || !aiSuggestion?.runId) return;
    setBusy(true);
    try {
      await assignmentAPI.decide(aiSuggestion.runId, { decision: 'rejected', decisionNote: 'Dismissed from the queue' });
      setOpen(false);
      onAssigned?.(value);
    } catch { /* stale — the refresh shows the true state */ }
    setBusy(false);
  };

  // A hand-over row closes the panel and hands the team to the caller's dialog.
  const pickHandOver = (team) => {
    if (busy) return;
    setOpen(false);
    onHandOver?.(team);
  };

  // Enter runs the same path as a click, so the away confirm, the hand-back
  // reason and the override prompt still appear.
  const runOption = (key) => {
    if (!key) return;
    if (key === 'unassigned') { pickUnassigned(); return; }
    if (key === 'ai') { if (!busy && aiState !== 'queued') aiAssign(); return; }
    const team = handOvers.find((h) => `h${h.id}` === key);
    if (team) { pickHandOver(team); return; }
    const t = people.find((p) => `t${p.id}` === key);
    if (t) assign(t.id);
  };
  const onSearchKeyDown = (e) => {
    const n = optionKeys.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIndex((i) => (i < 0 ? 0 : (i + 1) % n)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIndex((i) => (i <= 0 ? n - 1 : i - 1)); }
    else if (e.key === 'Home') { e.preventDefault(); setActiveIndex(0); }
    else if (e.key === 'End') { e.preventDefault(); setActiveIndex(n - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); runOption(activeKey); }
    else if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); setOpen(false); triggerRef.current?.focus(); }
  };
  // The option's accessible name carries the away state: "Alex Rivera, away, back Mon 16 Nov".
  const tagLocal = hasFreshServiceMembers(technicians);
  const optionLabel = (t) => [
    t.name,
    t.away ? (t.away.backOn ? `away, back ${dayLabel(t.away.backOn)}` : 'away') : null,
    tagLocal && t.origin === 'local' ? 'local agent' : null,
  ].filter(Boolean).join(', ');
  // Active row: the hover tint plus a thin primary accent on the left.
  const activeRowClass = 'bg-blue-50 dark:bg-blue-500/15 shadow-[inset_2px_0_0_hsl(var(--primary))]';

  const sm = size === 'sm';
  // Unassigned + a pending AI pick = a "proposed" slot the coordinator must
  // decide on. Rendered as a dashed capsule so it never reads as a committed
  // assignee.
  const proposed = !busy && !current && aiSuggestion?.state === 'suggested';
  // The pipeline is deciding right now — the trigger becomes the "AI
  // choosing…" shimmer slot (the answer lands here). Opening the picker still
  // works, so a manual assignment can override the run at any time.
  const thinking = !busy && !current && aiSuggestion?.state === 'analyzing';
  const topPct = typeof aiSuggestion?.score === 'number' ? Math.round(aiSuggestion.score * 100) : null;

  return (
    <span
      ref={rootRef}
      className="relative inline-flex min-w-0 w-full"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        ref={triggerRef}
        onClick={() => !disabled && setOpen((v) => !v)}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={current ? `Assignee: ${current.name} — change` : 'Unassigned — assign a member'}
        className={`tp-focus-ring group flex items-center gap-1.5 min-w-0 w-full border transition-colors text-left ${
          proposed || thinking ? 'rounded-full' : 'rounded-lg'
        } ${sm ? 'px-1.5 py-1' : 'px-2.5 py-1.5'} ${
          open ? 'border-blue-300 dark:border-blue-500/40 bg-card'
            : proposed ? 'border-dashed border-violet-300 dark:border-violet-500/40 bg-violet-50/60 dark:bg-violet-500/10 hover:bg-violet-50 dark:hover:bg-violet-500/15'
              : thinking ? 'tp-ai-think border-transparent'
                : 'border-transparent hover:border-border hover:bg-card'
        } disabled:cursor-not-allowed`}
      >
        {busy ? (
          <Loader2 className={`${sm ? 'w-4 h-4' : 'w-5 h-5'} animate-spin text-muted-foreground/75 flex-shrink-0`} aria-hidden="true" />
        ) : current ? (
          <>
            <PersonAvatar name={current.name} photoUrl={current.photoUrl} size={sm ? 'h-5 w-5' : 'h-7 w-7'} textSize={sm ? 'text-[8px]' : 'text-[10px]'} />
            {/* First-name-only below xl (tablet columns are narrow — QA 08-04);
                the full name stays in the tooltip + aria-label. */}
            <AgentFirstName name={current.name} className={`${sm ? 'text-xs' : 'text-sm'} text-foreground/85`} />
            {currentReadOnly && (
              <span
                title="Assigned in FreshService — not an active Ticket Pulse member, so they can only be (re)assigned in FreshService."
                className="flex-shrink-0 text-[8px] font-semibold uppercase tracking-wide px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-200"
              >
                read-only
              </span>
            )}
          </>
        ) : thinking ? (
          <>
            <span
              className={`${sm ? 'h-5 w-5' : 'h-7 w-7'} rounded-full bg-violet-100 dark:bg-violet-500/20 inline-flex items-center justify-center flex-shrink-0`}
              title="AI is choosing the best person for this ticket — assigning someone manually overrides the pick"
            >
              <Sparkles className={`${sm ? 'w-2.5 h-2.5' : 'w-3.5 h-3.5'} text-violet-600 dark:text-violet-300 tp-ai-twinkle`} aria-hidden="true" />
            </span>
            <span className="flex flex-col min-w-0 leading-tight">
              <span className={`${sm ? 'text-[8px]' : 'text-[9px]'} font-bold uppercase tracking-wider text-violet-600 dark:text-violet-300`}>AI choosing…</span>
              <span className={`${sm ? 'text-xs' : 'text-sm'} italic text-muted-foreground/75 truncate`}>best person for this</span>
            </span>
          </>
        ) : proposed ? (
          // Unassigned + a pending AI pick — a dashed "proposed" slot awaiting a
          // human decision, visually distinct from a committed assignee.
          <>
            <span className="relative flex-shrink-0" title={`AI suggests ${aiSuggestion.techName || 'a technician'}${topPct !== null ? ` — ${topPct}% match` : ''} · awaiting your approval`}>
              <PersonAvatar
                name={aiSuggestion.techName || '?'}
                photoUrl={technicians.find((t) => t.id === aiSuggestion.techId)?.photoUrl}
                size={sm ? 'h-5 w-5' : 'h-7 w-7'}
                textSize={sm ? 'text-[8px]' : 'text-[10px]'}
              />
              <span className={`absolute -bottom-0.5 -right-0.5 ${sm ? 'h-2.5 w-2.5' : 'h-3 w-3'} rounded-full bg-violet-600 ring-2 ring-card inline-flex items-center justify-center`} aria-hidden="true">
                <Sparkles className="w-[7px] h-[7px] text-white" />
              </span>
            </span>
            <span className="flex flex-col min-w-0 leading-tight">
              <span className={`${sm ? 'text-[8px]' : 'text-[9px]'} font-bold uppercase tracking-wider text-violet-600 dark:text-violet-300`}>
                Suggested{topPct !== null ? ` · ${topPct}%` : ''}
              </span>
              {aiSuggestion.techName
                ? <AgentFirstName name={aiSuggestion.techName} className={`${sm ? 'text-xs' : 'text-sm'} font-semibold text-foreground`} />
                : <span className={`${sm ? 'text-xs' : 'text-sm'} font-semibold text-foreground truncate`}>AI pick</span>}
            </span>
          </>
        ) : (
          <UnassignedBadge size={sm ? 'h-5 w-5' : 'h-7 w-7'} labelClass={sm ? 'text-xs' : 'text-sm'} variant={disabled ? (attention ? 'attentionMuted' : 'muted') : (attention ? 'attention' : 'interactive')} />
        )}
        {!disabled && (
          <ChevronDown className={`w-3.5 h-3.5 text-muted-foreground/50 group-hover:text-muted-foreground/75 ml-auto flex-shrink-0 ${open ? 'rotate-180' : ''} transition-transform`} aria-hidden="true" />
        )}
      </button>

      {open && panelPos && createPortal(
        <div
          ref={panelRef}
          data-testid="assignee-panel"
          className="fixed z-[60] w-64 tp-card rounded-xl shadow-soft p-1.5 animate-scaleIn"
          style={panelPos}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {aiSuggestion?.state === 'suggested' && !value && (
            <div className="mb-1.5 rounded-lg border border-violet-200 dark:border-violet-500/30 bg-gradient-to-r from-indigo-50 dark:from-indigo-500/15 to-violet-50/60 p-2">
              <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-violet-600 dark:text-violet-300 mb-1.5">
                <Sparkles className="w-3 h-3 flex-shrink-0" aria-hidden="true" /> Awaiting your decision
                {aiCandidates.length > 1 && (
                  <span className="ml-auto text-[9px] font-semibold text-muted-foreground/75 normal-case tracking-normal">{aiCandidates.length} candidates</span>
                )}
              </p>
              <div role="radiogroup" aria-label="AI candidates" className="space-y-0.5">
                {aiCandidates.map((c, i) => {
                  const selected = selectedAiTechId === c.techId;
                  const pct = typeof c.score === 'number' ? Math.round(c.score * 100) : null;
                  const photoUrl = technicians.find((t) => t.id === c.techId)?.photoUrl;
                  return (
                    <button
                      key={c.techId ?? i}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setSelectedAiTechId(c.techId)}
                      className={`tp-focus-ring w-full flex items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors ${selected ? 'bg-card ring-1 ring-violet-300 dark:ring-violet-500/40' : 'hover:bg-card/70'}`}
                    >
                      <span className={`flex-shrink-0 h-3.5 w-3.5 rounded-full border-[1.5px] inline-flex items-center justify-center ${selected ? 'border-violet-500' : 'border-input'}`} aria-hidden="true">
                        {selected && <span className="h-1.5 w-1.5 rounded-full bg-violet-500" />}
                      </span>
                      <PersonAvatar name={c.techName || '?'} photoUrl={photoUrl} size="h-6 w-6" textSize="text-[9px]" />
                      <span className="text-sm font-medium text-foreground truncate flex-1 min-w-0">{c.techName || 'Unknown'}</span>
                      {pct !== null && (
                        <span className="flex items-center gap-1.5 flex-shrink-0">
                          <span className="w-9 h-1.5 rounded-full bg-violet-100 dark:bg-violet-500/20 overflow-hidden" aria-hidden="true">
                            <span className="block h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500" style={{ width: `${pct}%` }} />
                          </span>
                          <span className="text-[10px] font-bold tabular-nums text-violet-600 dark:text-violet-300 w-7 text-right">{pct}%</span>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="mt-2 flex items-center gap-1.5">
                <button
                  onClick={() => approveSuggestion(selectedAiTechId)}
                  disabled={busy || !selectedAiTechId}
                  className="tp-focus-ring flex-1 inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-60"
                >
                  <Check className="w-3.5 h-3.5" aria-hidden="true" /> Approve
                </button>
                {onAiAssign && (
                  <button
                    onClick={() => { setOpen(false); onAiAssign(); }}
                    title="View the full AI analysis"
                    aria-label="View the full AI analysis"
                    className="tp-focus-ring h-8 w-8 inline-flex items-center justify-center rounded-md border border-indigo-200 dark:border-indigo-500/30 text-indigo-600 dark:text-indigo-300 hover:bg-indigo-100/60 dark:hover:bg-indigo-500/15 flex-shrink-0"
                  >
                    <Sparkles className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
                <button
                  onClick={rejectSuggestion}
                  disabled={busy}
                  title="Dismiss this suggestion — leaves the ticket unassigned"
                  aria-label="Dismiss this suggestion"
                  className="tp-focus-ring h-8 w-8 inline-flex items-center justify-center rounded-md border border-border text-muted-foreground/75 hover:text-muted-foreground hover:bg-muted/50 disabled:opacity-60 flex-shrink-0"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
          {(aiSuggestion?.state === 'analyzing' || aiSuggestion?.state === 'queued') && (
            <button
              onClick={onAiAssign ? () => { setOpen(false); onAiAssign(); } : undefined}
              className={`mb-1.5 w-full flex items-center gap-2 rounded-lg border border-indigo-100 dark:border-indigo-500/20 bg-indigo-50/60 dark:bg-indigo-500/10 px-2 py-1.5 text-left ${onAiAssign ? 'tp-focus-ring hover:bg-indigo-100/60 dark:hover:bg-indigo-500/15' : 'cursor-default'}`}
            >
              {aiSuggestion.state === 'analyzing'
                ? <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin flex-shrink-0" aria-hidden="true" />
                : <Sparkles className="w-3.5 h-3.5 text-indigo-400 flex-shrink-0" aria-hidden="true" />}
              <span className="text-xs font-medium text-indigo-700 dark:text-indigo-200">
                {aiSuggestion.state === 'analyzing' ? 'AI is analyzing this ticket…' : 'AI run queued for business hours'}
              </span>
            </button>
          )}
          <div className="relative mb-1">
            <Search className="w-3.5 h-3.5 text-muted-foreground/50 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              ref={inputRef}
              type="search"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={activeKey ? optionId(activeKey) : undefined}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onSearchKeyDown}
              placeholder="Find member…"
              aria-label="Filter technicians"
              autoComplete="off"
              className="tp-focus-ring w-full pl-8 pr-2 py-1.5 text-xs bg-muted/50 border border-border rounded-lg placeholder:text-muted-foreground/75"
            />
          </div>

          <div id={listId} role="listbox" aria-label="Choose assignee">
            <div className="max-h-64 overflow-y-auto settings-scrollbar">
              <button
                id={optionId('unassigned')}
                role="option"
                tabIndex={-1}
                aria-selected={activeKey === 'unassigned'}
                onClick={() => pickUnassigned()}
                onMouseMove={() => { if (activeKey !== 'unassigned') setActiveIndex(0); }}
                className={`tp-focus-ring w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-muted/50 text-left ${activeKey === 'unassigned' ? activeRowClass : ''}`}
              >
                <span className="h-6 w-6 rounded-full border-[1.5px] border-dashed border-input text-muted-foreground/75 inline-flex items-center justify-center flex-shrink-0">
                  <UserRound className="w-3 h-3" aria-hidden="true" />
                </span>
                <span className="text-sm text-muted-foreground italic">Unassigned</span>
                {value === null && <Check className="w-3.5 h-3.5 text-blue-600 dark:text-blue-300 ml-auto" aria-hidden="true" />}
              </button>
              {people.map((t, i) => (
                <Fragment key={t.id}>
                  {otherTeams.length > 0 && i === teamList.length && (
                    <span role="presentation" className="block px-2 pt-2 pb-0.5 text-[10px] font-medium text-muted-foreground">Other teams</span>
                  )}
                  <button
                    id={optionId(`t${t.id}`)}
                    role="option"
                    tabIndex={-1}
                    aria-selected={activeKey === `t${t.id}`}
                    aria-label={optionLabel(t)}
                    onClick={() => assign(t.id)}
                    onMouseMove={() => { if (activeKey !== `t${t.id}`) setActiveIndex(i + 1); }}
                    className={`tp-focus-ring w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-blue-50 dark:hover:bg-blue-500/15 ${
                      activeKey === `t${t.id}` ? activeRowClass : (t.id === value ? 'bg-blue-50/70 dark:bg-blue-500/10' : '')
                    }`}
                  >
                    <PersonAvatar name={t.name} photoUrl={t.photoUrl} size="h-6 w-6" textSize="text-[9px]" />
                    <span className="text-sm text-foreground/85 truncate">{t.name}</span>
                    {t.away && (
                      <span className="ml-auto whitespace-nowrap text-[10px] font-medium text-amber-700 dark:text-amber-300 flex-shrink-0" title="Off at the next working moment">{awayTag(t.away)}</span>
                    )}
                    {tagLocal && t.origin === 'local' && (
                      <span className="text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-500/20 text-blue-600 dark:text-blue-300 flex-shrink-0">Local</span>
                    )}
                    {t.id === value && <Check className="w-3.5 h-3.5 text-blue-600 dark:text-blue-300 ml-auto flex-shrink-0" aria-hidden="true" />}
                  </button>
                </Fragment>
              ))}
              {handOvers.length > 0 && otherTeams.length === 0 && (
                <span role="presentation" className="block px-2 pt-2 pb-0.5 text-[10px] font-medium text-muted-foreground">Teams</span>
              )}
              {handOvers.map((team, i) => {
                const key = `h${team.id}`;
                return (
                  <button
                    key={key}
                    id={optionId(key)}
                    role="option"
                    tabIndex={-1}
                    aria-selected={activeKey === key}
                    aria-label={`Hand over to ${team.label}`}
                    data-testid="hand-over-option"
                    title={`Forward the request to ${team.email}${team.notifiesRequester === false || team.notifyRequester === false ? '' : ', tell the requester'} and close the ticket here`}
                    onClick={() => pickHandOver(team)}
                    onMouseMove={() => { if (activeKey !== key) setActiveIndex(1 + people.length + i); }}
                    className={`tp-focus-ring w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-blue-50 dark:hover:bg-blue-500/15 ${activeKey === key ? activeRowClass : ''}`}
                  >
                    <span className="h-6 w-6 rounded-full bg-primary/10 text-primary inline-flex items-center justify-center flex-shrink-0">
                      <ArrowRightLeft className="w-3 h-3" aria-hidden="true" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-foreground/85 break-words">{team.label}</span>
                      <span className="block text-[10px] text-muted-foreground/75">Hand over: forward and close</span>
                    </span>
                  </button>
                );
              })}
              {people.length === 0 && handOvers.length === 0 && <p role="presentation" className="px-2 py-2 text-xs text-muted-foreground/75">No member matches “{query}”.</p>}
            </div>

            {showAi && (
              <div className="border-t border-border/60 mt-1 pt-1">
                <button
                  id={optionId('ai')}
                  role="option"
                  tabIndex={-1}
                  aria-selected={activeKey === 'ai'}
                  aria-disabled={busy || aiState === 'queued' ? 'true' : undefined}
                  onClick={aiAssign}
                  onMouseMove={() => { if (activeKey !== 'ai') setActiveIndex(optionKeys.length - 1); }}
                  disabled={busy || aiState === 'queued'}
                  className={`tp-focus-ring w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-indigo-50 dark:hover:bg-indigo-500/15 disabled:opacity-70 ${activeKey === 'ai' ? 'bg-indigo-50 dark:bg-indigo-500/15 shadow-[inset_2px_0_0_hsl(var(--primary))]' : ''}`}
                >
                  <span className="h-6 w-6 rounded-full bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 inline-flex items-center justify-center flex-shrink-0">
                    <Sparkles className="w-3 h-3" aria-hidden="true" />
                  </span>
                  {aiState === 'queued' ? (
                    <span className="text-sm font-medium text-indigo-700 dark:text-indigo-200">Queued — recommendation lands in Review</span>
                  ) : (
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-indigo-700 dark:text-indigo-200">Let AI assign</span>
                      <span className="block text-[10px] text-muted-foreground/75 truncate">
                        {onAiAssign ? 'Watch the pipeline live & approve inline' : 'Runs the assignment pipeline for this ticket'}
                      </span>
                    </span>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>,
        document.body,
      )}

      <HandBackReasonDialog
        open={Boolean(handBack)}
        mode={handBack?.mode || 'unassign'}
        toName={handBack?.toName || null}
        categoryLabel={categoryLabel}
        requireReason={selfHandBack}
        personName={current?.name || null}
        busy={handBackBusy}
        error={handBack?.error || null}
        returnFocusRef={triggerRef}
        onSubmit={submitHandBack}
        onCancel={() => { if (!handBackBusy) setHandBack(null); }}
      />

      <AwayAssignConfirm
        open={Boolean(awayAsk)}
        people={awayAsk ? [{ name: awayAsk.tech.name, away: awayAsk.tech.away }] : []}
        onConfirm={() => { const id = awayAsk?.techId; awayOkRef.current = id; setAwayAsk(null); assignNow(id); }}
        onCancel={() => { setAwayAsk(null); setOpen(true); }}
      />

      {/* QA 12-18 #4: "This is the … family ticket for … Assign anyway?" */}
      {family.dialog}

      <OverridePromptToast
        prompt={overridePrompt.prompt}
        state={overridePrompt.state}
        onReason={overridePrompt.sendReason}
        onDismiss={overridePrompt.dismiss}
      />
    </span>
  );
}
