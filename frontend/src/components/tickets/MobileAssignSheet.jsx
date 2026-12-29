import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Drawer } from 'vaul';
import { ArrowRightLeft, Check, Loader2, Search, Sparkles, UserPlus, UserRound, X } from 'lucide-react';
import { PersonAvatar, TagChip, ticketCategoryLabels } from './ticketUi';
import { OverridePromptToast, useOverridePrompt } from './OverridePrompt';
import HandBackReasonDialog from './HandBackReasonDialog';
import AwayAssignConfirm from './AwayAssignConfirm';
import { awayTag } from '../../utils/away';
import { assignmentAPI, ticketsAPI } from '../../services/api';
import { useCurrentIdentity } from '../../utils/currentIdentity';
import { asksChangeReason, isNoReasonCode, isSignedInAs, splitTeams } from '../../utils/handBack';
import { offersHandOver, visibleOtherTeams } from '../../utils/handOver';
import { hasFreshServiceMembers, pickableFor } from '../../utils/localMembers';
import { familyConfirmText, needsFamilyConfirm, useFamilyParentConfirm } from './FamilyParentConfirm';

/**
 * Touch-first assignment for the mobile Tickets queue: a bottom sheet (vaul)
 * that leads with the ranked AI candidates (one-tap Approve), shows the current
 * assignee, and offers a big-tap member list. The search field is deliberately
 * NOT auto-focused, so the on-screen keyboard only appears when the user taps
 * it — the queue-row picker on desktop pops a keyboard, which felt crude on a
 * phone. Mirrors AssigneePicker's write paths (assign / decide / triage).
 */
export default function MobileAssignSheet({
  ticket,
  open,
  onClose,
  technicians = [],
  assignFn = null, // FS write-back with confirmation (FS-born tickets)
  onAssigned,
  canReview = false,
  canSeeAi = false, // read/act split (QA 08-19 #2): non-reviewers SEE the suggestion, read-only
  onAiAssign = null, // open the full "Review…" AI modal
  // DS hand-over (Nov 2026): teams to hand the ticket over to; a row closes the
  // sheet and calls onHandOver(team) (the caller opens the dialog). Never assigns.
  handOverTeams = [],
  onHandOver = null,
  // QA 11-30: hide the assignable-only "Other teams" people (the current
  // assignee keeps their row). Same contract as AssigneePicker's prop:
  // null = whenever the sheet shows a hand-over row.
  hideOtherTeams = null,
  // Dec 2026: "Assign to me" as the sheet's first row (the ticket page's old
  // header "Pick up"). The caller decides when it shows (utils/assignToMe) and
  // owns the flow: the first tap asks to confirm (`assignToMeConfirming`),
  // the second assigns and the sheet closes.
  onAssignToMe = null,
  assignToMeConfirming = false,
  assignToMeBusy = false,
  // QA 12-18 #4: a family parent (default: the ticket's own) asks before it
  // moves away from the Comings & Goings owner.
  familyParent: familyParentProp = null,
}) {
  const familyParent = familyParentProp || ticket?.familyParent || null;
  const family = useFamilyParentConfirm();
  const familyOkRef = useRef(false);
  const awayOkRef = useRef(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [selectedAiTechId, setSelectedAiTechId] = useState(null);
  const searchRef = useRef(null);
  // Correction feedback loop: manual pick over a completed AI decision — same
  // one-click "why the override?" toast as the desktop picker.
  const overridePrompt = useOverridePrompt();

  const ticketId = ticket?.id;
  const value = ticket?.assignedTechId ?? null;
  const ai = ticket?.ai || null;
  const ticketOrigin = ticket?.origin || null;

  // Prefer the row's own assignee object so deactivated / FS-only agents still
  // resolve by name (they're absent from the active technicians list).
  const activeMatch = technicians.find((t) => t.id === value) || null;
  const current = activeMatch || (value != null ? ticket?.assignedTech || null : null);
  const currentReadOnly = Boolean(current) && !activeMatch;
  // Hand-back reason (QA 09-25 item 3). The sheet closes first (its drawer
  // traps focus), so everything the write needs is captured at tap time.
  const me = useCurrentIdentity();
  // QA 10-16 item 1: moving it to another person asks the same question.
  const [handBack, setHandBack] = useState(null); // { mode, toId, toName, ticketId, assignFn, onAssigned, current, requireReason, categoryLabel, error }
  const [handBackBusy, setHandBackBusy] = useState(false);
  // 31 Oct 2026 (Vahid): picking someone who is off asks first.
  const [awayAsk, setAwayAsk] = useState(null); // { techId, tech }

  const aiCandidates = useMemo(() => {
    if (ai?.state !== 'suggested') return [];
    if (Array.isArray(ai.candidates) && ai.candidates.length) return ai.candidates.filter((c) => c.techId != null);
    return ai.techId != null ? [{ techId: ai.techId, techName: ai.techName, score: ai.score }] : [];
  }, [ai]);

  useEffect(() => {
    if (open) { setQuery(''); setSelectedAiTechId(aiCandidates[0]?.techId ?? null); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ticketId, ai?.runId]);

  const members = useMemo(() => {
    const q = query.trim().toLowerCase();
    // Local agents can't hold an FS-born ticket while FreshService is used.
    let list = pickableFor(technicians, ticketOrigin);
    if (q) list = list.filter((t) => t.name.toLowerCase().includes(q));
    return list;
  }, [technicians, query, ticketOrigin]);

  const tagLocal = hasFreshServiceMembers(technicians);
  const done = (techId) => { onClose?.(); onAssigned?.(techId); };
  const hidesOthers = hideOtherTeams ?? offersHandOver(handOverTeams, onHandOver);
  const { team: teamMembers, others: otherTeams } = useMemo(() => {
    const split = splitTeams(members);
    return { team: split.team, others: visibleOtherTeams(split.others, { hide: hidesOthers, currentId: value }) };
  }, [members, hidesOthers, value]);
  // DS hand-over (Nov 2026): "Hand over to <team>" rows after the people.
  const handOvers = useMemo(() => {
    if (typeof onHandOver !== 'function' || !Array.isArray(handOverTeams)) return [];
    const q = query.trim().toLowerCase();
    return handOverTeams.filter((t) => t && t.id != null && t.label && (!q || String(t.label).toLowerCase().includes(q)));
  }, [handOverTeams, onHandOver, query]);

  const scopeLabel = (() => {
    const { category, subcategory } = ticketCategoryLabels(ticket || {});
    return [category, subcategory].filter(Boolean).join(' / ') || null;
  })();
  const askWhy = (mode, toTech = null) => {
    setHandBack({
      mode,
      toId: toTech?.id ?? null,
      toName: toTech?.name || null,
      ticketId, assignFn, onAssigned, current, requireReason: isSignedInAs(me, current), categoryLabel: scopeLabel, error: null,
    });
    onClose?.();
  };

  // A write that says when a family-parent move was confirmed, and asks when
  // the server refuses one the sheet did not see coming.
  const writeFor = (fn, tid, target, extra) => {
    let base = familyOkRef.current ? { ...(extra || {}), confirmFamilyParent: true } : extra;
    // QA 12-21: "Assign anyway" on the away question also answers the server's on-leave question.
    if (awayOkRef.current !== null && awayOkRef.current === target) base = { ...(base || {}), confirmOnLeave: true };
    return family.guard((x) => (fn ? (x ? fn(target, x) : fn(target)) : (x ? ticketsAPI.assign(tid, target, x) : ticketsAPI.assign(tid, target))), base);
  };
  // QA 12-18 #4: true = asked first (the pick continues from `then` once confirmed).
  const askFamilyFirst = (target, then) => {
    familyOkRef.current = false;
    if (ticketId == null || !needsFamilyConfirm(familyParent, value, target)) return false;
    onClose?.();
    family.confirm(familyConfirmText(familyParent)).then((ok) => {
      if (!ok) return;
      familyOkRef.current = true;
      then();
    });
    return true;
  };

  const pickUnassigned = (familyAsked = false) => {
    if (busy) return;
    if (!familyAsked && askFamilyFirst(null, () => pickUnassigned(true))) return;
    if (value == null) { assign(null, { familyAsked: true }); return; }
    askWhy('unassign');
  };

  const submitHandBack = async (reason) => {
    if (!handBack || handBackBusy) return;
    const ctx = handBack;
    const target = ctx.mode === 'reassign' ? ctx.toId : null;
    setHandBackBusy(true);
    setHandBack(null);
    try {
      const res = await writeFor(ctx.assignFn, ctx.ticketId, target, { handBack: reason });
      // Skipped on a move away from an AI pick: still ask "why the override?".
      if (target != null && isNoReasonCode(reason?.code)) overridePrompt.maybePrompt(res, ctx.ticketId, target);
      ctx.onAssigned?.(target);
    } catch (err) {
      if (err?.message !== 'cancelled') {
        setHandBack({ ...ctx, error: err?.response?.data?.message || err?.message || (target ? 'Could not reassign' : 'Could not unassign') });
      }
    }
    setHandBackBusy(false);
  };

  const assign = (techId, { familyAsked = false } = {}) => {
    if (busy) return;
    if (!familyAsked && askFamilyFirst(techId, () => assign(techId, { familyAsked: true }))) return;
    const toTech = technicians.find((t) => t.id === techId) || null;
    if (toTech?.away && techId !== value) {
      setAwayAsk({ techId, tech: toTech });
      onClose?.();
      return;
    }
    assignNow(techId);
  };

  const assignNow = async (techId) => {
    if (busy) return;
    const toTech = technicians.find((t) => t.id === techId) || null;
    if (ticketId != null && asksChangeReason({ fromId: value, toId: techId, toTech, me })) {
      askWhy('reassign', toTech);
      return;
    }
    setBusy(true);
    try {
      const res = await writeFor(assignFn, ticketId, techId);
      // {success, data} envelope — aiOverride flags a manual pick that
      // overrode a completed AI decision (native assign and FS write-back).
      overridePrompt.maybePrompt(res, ticketId, techId);
      done(techId);
    } catch { /* cancelled or failed — the silent refresh shows the true state */ }
    setBusy(false);
  };

  const approve = async () => {
    const chosen = selectedAiTechId ?? ai?.techId;
    if (busy || !ai?.runId || !chosen) return;
    setBusy(true);
    try {
      // QA 12-18 #4 (review round 2): a family parent asks the family question first.
      await family.guard((x) => assignmentAPI.decide(ai.runId, { decision: 'approved', assignedTechId: chosen, ...(x || {}) }));
      done(chosen);
    } catch { /* stale suggestion — refresh shows the true state */ }
    setBusy(false);
  };

  const letAiAssign = async () => {
    if (busy) return;
    if (onAiAssign) { onClose?.(); onAiAssign(); return; }
    setBusy(true);
    try { await ticketsAPI.triage(ticketId); done(value); } catch { /* non-fatal */ }
    setBusy(false);
  };

  // Read/act split (QA 08-19 #2): reviewers get the actionable candidate card
  // (radio + Approve → reviewer-gated decide endpoint); other members get a
  // read-only info card — same facts, nothing clickable that could 403.
  const seeAi = canReview || canSeeAi;
  const showAiCard = canReview && ai?.state === 'suggested' && !value && aiCandidates.length > 0;
  const showAiInfoCard = !canReview && seeAi && ai?.state === 'suggested' && !value && aiCandidates.length > 0;
  const showAiPending = seeAi && (ai?.state === 'analyzing' || ai?.state === 'queued');

  return (
    <>
      {/* Outside the drawer portal so the toast survives the sheet closing
          right after a successful assign (the component stays mounted). */}
      <AwayAssignConfirm
        open={Boolean(awayAsk)}
        people={awayAsk ? [{ name: awayAsk.tech.name, away: awayAsk.tech.away }] : []}
        onConfirm={() => { const id = awayAsk?.techId; awayOkRef.current = id; setAwayAsk(null); assignNow(id); }}
        onCancel={() => setAwayAsk(null)}
      />
      <HandBackReasonDialog
        open={Boolean(handBack)}
        mode={handBack?.mode || 'unassign'}
        toName={handBack?.toName || null}
        categoryLabel={handBack?.categoryLabel || null}
        requireReason={handBack?.requireReason !== false}
        personName={handBack?.current?.name || null}
        busy={handBackBusy}
        error={handBack?.error || null}
        onSubmit={submitHandBack}
        onCancel={() => { if (!handBackBusy) setHandBack(null); }}
      />
      {family.dialog}
      <OverridePromptToast
        prompt={overridePrompt.prompt}
        state={overridePrompt.state}
        onReason={overridePrompt.sendReason}
        onDismiss={overridePrompt.dismiss}
      />
      <Drawer.Root open={open} onOpenChange={(o) => { if (!o) onClose?.(); }} shouldScaleBackground>
        <Drawer.Portal>
          <Drawer.Overlay className="md:hidden fixed inset-0 z-[70] bg-slate-900/40" />
          <Drawer.Content className="md:hidden fixed inset-x-0 bottom-0 z-[70] flex flex-col rounded-t-2xl bg-card shadow-soft max-h-[90vh] focus:outline-none">
            <Drawer.Title className="sr-only">Assign ticket</Drawer.Title>
            <div className="pt-2.5 pb-1 flex justify-center shrink-0" aria-hidden="true">
              <span className="h-1.5 w-10 rounded-full bg-muted-foreground/40" />
            </div>

            {/* Ticket context */}
            <div className="px-4 pb-2 shrink-0 flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="font-mono text-[11px] font-semibold text-muted-foreground/75">{ticket?.displayRef}</p>
                <p className="text-sm font-semibold text-foreground line-clamp-2">{ticket?.subject || '(no subject)'}</p>
                {/* Context for the assignment decision (gap plan 2 P1.2) */}
                {(() => {
                  const { category, subcategory } = ticketCategoryLabels(ticket || {});
                  const label = subcategory || category;
                  const tags = ticket?.tags || [];
                  if (!label && tags.length === 0) return null;
                  return (
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {label && <span className="text-[11px] text-muted-foreground truncate max-w-[60%]">{label}</span>}
                      {tags.slice(0, 3).map((tag) => <TagChip key={tag.id} tag={tag} size="xs" />)}
                      {tags.length > 3 && <span className="text-[10px] text-muted-foreground/75">+{tags.length - 3}</span>}
                    </div>
                  );
                })()}
              </div>
              <button
                onClick={onClose}
                aria-label="Close"
                className="tp-focus-ring shrink-0 h-8 w-8 rounded-full inline-flex items-center justify-center text-muted-foreground/75 hover:bg-muted"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="overflow-y-auto settings-scrollbar px-4 pb-2">
              {typeof onAssignToMe === 'function' && (
                <button
                  type="button"
                  onClick={() => {
                    if (assignToMeConfirming) onClose?.();
                    onAssignToMe();
                  }}
                  disabled={busy || assignToMeBusy}
                  data-testid="sheet-assign-to-me"
                  className="tp-focus-ring mb-1 flex w-full items-center gap-2.5 rounded-lg px-2 py-2.5 text-left active:bg-blue-50 dark:active:bg-blue-500/15 disabled:opacity-60"
                >
                  <span className="inline-flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden="true">
                    {assignToMeBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
                  </span>
                  <span className="flex-1 text-sm font-medium text-primary">
                    {assignToMeConfirming ? 'Tap again to assign to me' : 'Assign to me'}
                  </span>
                </button>
              )}
              {/* Current assignee */}
              {current && (
                <div className="mb-2 flex items-center gap-2.5 rounded-xl border border-border bg-muted/50 px-3 py-2.5">
                  <PersonAvatar name={current.name} photoUrl={current.photoUrl} size="h-9 w-9" textSize="text-xs" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/75">Currently assigned</span>
                    <span className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold text-foreground truncate">{current.name}</span>
                      {currentReadOnly && (
                        <span className="flex-shrink-0 text-[8px] font-semibold uppercase tracking-wide px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-200">read-only</span>
                      )}
                    </span>
                  </span>
                  <button
                    onClick={() => pickUnassigned()}
                    disabled={busy}
                    className="tp-focus-ring shrink-0 text-xs font-medium text-muted-foreground px-2.5 py-2 rounded-lg hover:bg-muted disabled:opacity-60"
                  >
                  Unassign
                  </button>
                </div>
              )}

              {/* AI ranked candidates */}
              {showAiCard && (
                <div className="mb-2 rounded-xl border border-indigo-200 dark:border-indigo-500/30 bg-gradient-to-br from-indigo-50 dark:from-indigo-500/15 to-violet-50/60 p-2.5">
                  <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-indigo-500 mb-1.5">
                    <Sparkles className="w-3 h-3" aria-hidden="true" /> AI suggests
                  </p>
                  <div role="radiogroup" aria-label="AI candidates" className="space-y-1">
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
                          className={`tp-focus-ring w-full flex items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors ${selected ? 'bg-card ring-1 ring-indigo-300 dark:ring-indigo-500/40' : 'active:bg-card/70'}`}
                        >
                          <span className={`flex-shrink-0 h-4 w-4 rounded-full border-[1.5px] inline-flex items-center justify-center ${selected ? 'border-indigo-500' : 'border-input'}`} aria-hidden="true">
                            {selected && <span className="h-2 w-2 rounded-full bg-indigo-500" />}
                          </span>
                          <PersonAvatar name={c.techName || '?'} photoUrl={photoUrl} size="h-8 w-8" textSize="text-[10px]" />
                          <span className="text-sm font-medium text-foreground truncate flex-1">{c.techName || 'Unknown'}</span>
                          {pct !== null && <span className="text-xs tabular-nums text-muted-foreground flex-shrink-0">{pct}%</span>}
                          {i === 0 && <span className="text-[8px] font-bold uppercase tracking-wider bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-200 px-1 rounded flex-shrink-0">AI</span>}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    onClick={approve}
                    disabled={busy || !selectedAiTechId}
                    className="tp-focus-ring mt-2 w-full min-h-[44px] rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-60 inline-flex items-center justify-center gap-1.5"
                  >
                    {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Check className="w-4 h-4" aria-hidden="true" />}
                  Approve
                  </button>
                </div>
              )}

              {/* Read-only AI card for non-reviewers: same suggestion facts, no
                  radios, no Approve — the decision belongs to a reviewer. */}
              {showAiInfoCard && (
                <div
                  className="mb-2 rounded-xl border border-indigo-200 dark:border-indigo-500/30 bg-gradient-to-br from-indigo-50 dark:from-indigo-500/15 to-violet-50/60 p-2.5"
                  title="AI suggestion — waiting on a reviewer's approval"
                >
                  <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-indigo-500 mb-1.5">
                    <Sparkles className="w-3 h-3" aria-hidden="true" /> AI suggests
                  </p>
                  <div className="space-y-1">
                    {aiCandidates.map((c, i) => {
                      const pct = typeof c.score === 'number' ? Math.round(c.score * 100) : null;
                      const photoUrl = technicians.find((t) => t.id === c.techId)?.photoUrl;
                      return (
                        <div key={c.techId ?? i} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5">
                          <PersonAvatar name={c.techName || '?'} photoUrl={photoUrl} size="h-8 w-8" textSize="text-[10px]" />
                          <span className="text-sm font-medium text-foreground truncate flex-1">{c.techName || 'Unknown'}</span>
                          {pct !== null && <span className="text-xs tabular-nums text-muted-foreground flex-shrink-0">{pct}%</span>}
                          {i === 0 && <span className="text-[8px] font-bold uppercase tracking-wider bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-200 px-1 rounded flex-shrink-0">AI</span>}
                        </div>
                      );
                    })}
                  </div>
                  <p className="mt-1.5 text-[11px] font-medium text-indigo-500">
                    Waiting on a reviewer&rsquo;s approval — you can still assign someone below.
                  </p>
                </div>
              )}

              {showAiPending && (canReview && onAiAssign ? (
                <button
                  onClick={() => { onClose?.(); onAiAssign(); }}
                  className="mb-2 w-full flex items-center gap-2 rounded-xl border border-indigo-100 dark:border-indigo-500/20 bg-indigo-50/60 dark:bg-indigo-500/10 px-3 py-2.5 text-left"
                >
                  {ai.state === 'analyzing'
                    ? <Loader2 className="w-4 h-4 text-indigo-500 animate-spin flex-shrink-0" aria-hidden="true" />
                    : <Sparkles className="w-4 h-4 text-indigo-400 flex-shrink-0" aria-hidden="true" />}
                  <span className="text-sm font-medium text-indigo-700 dark:text-indigo-200">
                    {ai.state === 'analyzing' ? 'AI is analyzing this ticket…' : 'AI run queued for business hours'}
                  </span>
                </button>
              ) : (
                <div className="mb-2 w-full flex items-center gap-2 rounded-xl border border-indigo-100 dark:border-indigo-500/20 bg-indigo-50/60 dark:bg-indigo-500/10 px-3 py-2.5 text-left">
                  {ai.state === 'analyzing'
                    ? <Loader2 className="w-4 h-4 text-indigo-500 animate-spin flex-shrink-0" aria-hidden="true" />
                    : <Sparkles className="w-4 h-4 text-indigo-400 flex-shrink-0" aria-hidden="true" />}
                  <span className="text-sm font-medium text-indigo-700 dark:text-indigo-200">
                    {ai.state === 'analyzing' ? 'AI is analyzing this ticket…' : 'AI run queued for business hours'}
                  </span>
                </div>
              ))}

              {/* Search — no autoFocus, so the keyboard only appears when tapped */}
              <div className="relative mb-1.5">
                <Search className="w-4 h-4 text-muted-foreground/50 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search members…"
                  aria-label="Search members"
                  className="tp-focus-ring w-full pl-9 pr-3 min-h-[44px] text-sm bg-muted/50 border border-border rounded-xl placeholder:text-muted-foreground/75"
                />
              </div>

              <div className="pb-1">
                <button
                  onClick={() => pickUnassigned()}
                  className="tp-focus-ring w-full flex items-center gap-2.5 px-2 py-2.5 rounded-lg active:bg-muted text-left"
                >
                  <span className="h-8 w-8 rounded-full border-[1.5px] border-dashed border-input text-muted-foreground/75 inline-flex items-center justify-center flex-shrink-0">
                    <UserRound className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <span className="text-sm text-muted-foreground italic flex-1">Unassigned</span>
                  {value === null && <Check className="w-4 h-4 text-blue-600 dark:text-blue-300 flex-shrink-0" aria-hidden="true" />}
                </button>
                {[...teamMembers, ...otherTeams].map((t, i) => (
                  <Fragment key={t.id}>
                    {otherTeams.length > 0 && i === teamMembers.length && (
                      <p className="px-2 pt-3 pb-1 text-[11px] font-medium text-muted-foreground">Other teams</p>
                    )}
                    <button
                      onClick={() => assign(t.id)}
                      disabled={busy}
                      className={`tp-focus-ring w-full flex items-center gap-2.5 px-2 py-2.5 rounded-lg text-left active:bg-blue-50 dark:active:bg-blue-500/15 disabled:opacity-60 ${t.id === value ? 'bg-blue-50/70 dark:bg-blue-500/10' : ''}`}
                    >
                      <PersonAvatar name={t.name} photoUrl={t.photoUrl} size="h-8 w-8" textSize="text-[10px]" />
                      <span className="text-sm text-foreground/85 truncate flex-1">{t.name}</span>
                      {t.away && <span className="whitespace-nowrap text-[11px] font-medium text-amber-700 dark:text-amber-300 flex-shrink-0">{awayTag(t.away)}</span>}
                      {tagLocal && t.origin === 'local' && (
                        <span className="text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-500/20 text-blue-600 dark:text-blue-300 flex-shrink-0">Local</span>
                      )}
                      {t.id === value && <Check className="w-4 h-4 text-blue-600 dark:text-blue-300 flex-shrink-0" aria-hidden="true" />}
                    </button>
                  </Fragment>
                ))}
                {handOvers.length > 0 && otherTeams.length === 0 && (
                  <p className="px-2 pt-3 pb-1 text-[11px] font-medium text-muted-foreground">Teams</p>
                )}
                {handOvers.map((team) => (
                  <button
                    key={`h${team.id}`}
                    onClick={() => { onClose?.(); onHandOver?.(team); }}
                    disabled={busy}
                    data-testid="hand-over-option"
                    className="tp-focus-ring w-full flex items-center gap-2.5 px-2 py-2.5 rounded-lg text-left active:bg-blue-50 dark:active:bg-blue-500/15 disabled:opacity-60"
                  >
                    <span className="h-8 w-8 rounded-full bg-primary/10 text-primary inline-flex items-center justify-center flex-shrink-0">
                      <ArrowRightLeft className="w-4 h-4" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-foreground/85 break-words">{team.label}</span>
                      <span className="block text-xs text-muted-foreground/75">Hand over: forward and close</span>
                    </span>
                  </button>
                ))}
                {teamMembers.length + otherTeams.length === 0 && handOvers.length === 0 && <p className="px-2 py-3 text-sm text-muted-foreground/75">No member matches “{query}”.</p>}
              </div>
            </div>

            {/* Footer: AI actions */}
            {canReview && (
              <div className="border-t border-border/60 px-4 py-2.5 shrink-0 flex items-center gap-2 pb-safe">
                <button
                  onClick={letAiAssign}
                  disabled={busy}
                  className="tp-focus-ring flex-1 min-h-[44px] rounded-xl border border-indigo-200 dark:border-indigo-500/30 text-indigo-700 dark:text-indigo-200 text-sm font-semibold inline-flex items-center justify-center gap-1.5 active:bg-indigo-50 dark:active:bg-indigo-500/15 disabled:opacity-60"
                >
                  <Sparkles className="w-4 h-4" aria-hidden="true" /> Let AI assign
                </button>
                {onAiAssign && (
                  <button
                    onClick={() => { onClose?.(); onAiAssign(); }}
                    className="tp-focus-ring flex-1 min-h-[44px] rounded-xl border border-border text-muted-foreground text-sm font-medium active:bg-muted/50"
                  >
                  Review…
                  </button>
                )}
              </div>
            )}
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>
    </>
  );
}
