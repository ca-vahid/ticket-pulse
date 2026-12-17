import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity, ArrowUpRight, Check, ChevronDown, CircleAlert, CircleMinus, Forward, Lock, Mail, MessageCircleQuestion, Minimize2, PenLine, ShieldAlert, Users, X,
} from 'lucide-react';
import RichTextEditor, { isRichContent } from './RichTextEditor';
import { HandoffPanel } from './ApprovalHandoff';
import { SafeHtml } from './ticketUi';
import { ConditionsEditor, ConditionsReview, conditionsWaitingOn, readConditions } from './ApprovalConditions';
import { CLOSE_REASON_OPTIONS, closeReasonLabel } from '../../utils/approvalCloseReasons';
import { useTicketTime } from './TicketTime';

/**
 * Approvals v3 — the one composer every approver surface uses (magic-link
 * page, the ticket's Approvals tab, the Approvals inbox). Mail-client sized
 * (260 px editor by default) with tabs:
 *
 *   Approve · Approve with conditions · Ask or reply · Not approved · Close the approval · Escalate · Forward
 *
 * 29 Oct 2026 (Vahid): "Close the approval" ends a request that is neither a
 * yes nor a no (the requester no longer needs it, or it is handled another
 * way) with a reason; the ticket stays open and the agent is told to carry
 * on. "Ask or reply" can send a plain reply that waits for nothing.
 *
 * 26 Oct 2026: approving with conditions sends them to the technician to
 * answer one by one; the request comes back here with the answers and is
 * only approved when the approver accepts them (ApprovalConditions.jsx).
 *
 * "Ask a question" has two audiences — the requester (To requester, Cc agent
 * + approver chain) or the approvers/agent only (never the requester) — and
 * every recipient is a chip the approver can untick.
 *
 * Callbacks return promises; the parent updates its own state on success.
 *   onDecide(decision, note, noteHtml, { conditionNote, conditionNoteHtml, conditions, notifyRequester, closeReason })
 *
 * QA 09-18 #1: the ticket requester is NOT on the decision e-mail unless the
 * approver ticks the large "Also e-mail the requester" box - a rejection note
 * written for the agents reached an end user on 18 Sep 2026.
 *   onAsk({ kind, mode, to, cc, bodyText, bodyHtml })
 *   onHandoff({ mode, note, toEmail })
 */

function isEditableTarget(target) {
  if (!target || typeof target.closest !== 'function') return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]'));
}

function Kbd({ children, onSolid = false }) {
  return (
    <kbd aria-hidden="true" className={`ml-1 rounded border px-1.5 py-px font-mono text-[11px] leading-none ${onSolid ? 'border-white/40 text-white/90' : 'border-border text-muted-foreground'}`}>
      {children}
    </kbd>
  );
}

const TABS = [
  { key: 'approved', label: 'Approve', Icon: Check, tone: 'text-emerald-700 dark:text-emerald-200', active: 'border-emerald-500 text-emerald-700 dark:text-emerald-200' },
  { key: 'condition', label: 'Approve with conditions', Icon: PenLine, tone: 'text-emerald-700 dark:text-emerald-200', active: 'border-emerald-500 text-emerald-700 dark:text-emerald-200' },
  { key: 'question', label: 'Ask or reply', Icon: MessageCircleQuestion, tone: 'text-violet-700 dark:text-violet-200', active: 'border-violet-500 text-violet-700 dark:text-violet-200' },
  { key: 'rejected', label: 'Not approved', Icon: X, tone: 'text-red-700 dark:text-red-200', active: 'border-red-500 text-red-700 dark:text-red-200' },
  { key: 'closed', label: 'Close the approval', Icon: CircleMinus, tone: 'text-sky-700 dark:text-sky-200', active: 'border-sky-500 text-sky-700 dark:text-sky-200' },
  { key: 'escalate', label: 'Escalate', Icon: ArrowUpRight, tone: 'text-amber-700 dark:text-amber-200', active: 'border-amber-500 text-amber-700 dark:text-amber-200' },
  { key: 'forward', label: 'Forward', Icon: Forward, tone: 'text-foreground', active: 'border-primary text-primary' },
];

const PLACEHOLDER = {
  approved: 'Optional note — the agent and the other approvers read it in the decision e-mail (the requester too, only if you tick the box below).',
  condition: 'Optional note for the technician, e.g. why these conditions matter.',
  question: 'Your question or reply…',
  rejected: 'Why not — required. The agents read it; the requester only if you tick the box below.',
  closed: 'What happened, e.g. “Jack says he does not need it after all.” The agent reads it in the e-mail.',
};

/**
 * Confirmation sheet: every approve / reject / escalate / forward pauses here
 * first so a stray click or an "A" typed into the wrong window cannot decide.
 */
export function ConfirmSheet({ pending, approval, onConfirm, onCancel, busy }) {
  const first = useRef(null);
  useEffect(() => { first.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); onCancel(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  if (!pending) return null;
  const { decision, note, conditionNote, conditions, amountLabel, notifyRequester, closeReason } = pending;
  const agentName = approval?.requestedByName || approval?.agentName || 'the technician';
  const answered = conditionsWaitingOn(approval?.conditions, approval?.status) === 'approver';
  const requesterWho = approval?.requesterName ? `the requester (${approval.requesterName})` : 'the requester';
  const ref = approval?.ticketRef || '';
  const forWhom = approval?.requesterName ? ` for ${approval.requesterName}` : '';
  const verbs = {
    approved: conditions?.length
      ? { title: `Send ${conditions.length === 1 ? 'this condition' : `these ${conditions.length} conditions`} to ${agentName}?`, cta: 'Yes, send the conditions', tone: 'bg-emerald-600 hover:bg-emerald-700', Icon: PenLine }
      : { title: answered ? 'Approve, accepting these answers?' : conditionNote ? 'Approve with this condition?' : 'Approve this request?', cta: answered ? 'Yes, approve' : conditionNote ? 'Yes, approve with condition' : 'Yes, approve', tone: 'bg-emerald-600 hover:bg-emerald-700', Icon: Check },
    rejected: { title: 'Mark this request as not approved?', cta: 'Yes, not approved', tone: 'bg-red-600 hover:bg-red-700', Icon: X },
    closed: { title: 'Close this approval without a decision?', cta: 'Yes, close the approval', tone: 'bg-sky-600 hover:bg-sky-700', Icon: CircleMinus },
    escalate: { title: `Escalate to ${approval?.nextTier?.name || 'the next tier'}?`, cta: 'Yes, escalate', tone: 'bg-amber-600 hover:bg-amber-700', Icon: ArrowUpRight },
    forward: { title: `Forward to ${pending.toName || pending.toEmail || 'this person'}?`, cta: 'Yes, forward', tone: 'bg-primary hover:bg-blue-700', Icon: Forward },
  };
  const v = verbs[decision] || verbs.approved;
  let consequence;
  if (decision === 'approved' && conditions?.length) {
    consequence = `It is not approved yet. ${agentName} answers each condition, can or can't be met and how, and the answers come back to you to decide. Nothing goes to the requester.`;
  } else if (decision === 'approved') {
    consequence = approval?.autoEscalates
      ? `${amountLabel || 'The amount'} is over your ${approval.tierName || 'tier'} limit${approval.amountLimitLabel ? ` (${approval.amountLimitLabel})` : ''}. Your approval is recorded and the request moves on to ${approval.nextTier?.approverNames?.join(', ') || approval.nextTier?.name || 'the next tier'} automatically.`
      : `This ends the request — the agent and the other approvers get the decision by e-mail${answered ? ', with the agreed conditions' : conditionNote ? ', with your condition' : ''}${notifyRequester ? `, and so does ${requesterWho}` : `. ${requesterWho[0].toUpperCase()}${requesterWho.slice(1)} is not e-mailed`}. You can change your mind later only from inside the app.`;
  } else if (decision === 'rejected') {
    consequence = notifyRequester
      ? `This ends the request with your reason. The agent, the other approvers and ${requesterWho} are notified right away.`
      : `This ends the request with your reason. The agent and the other approvers are notified right away — ${requesterWho} is not e-mailed, the agent follows up.`;
  } else if (decision === 'closed') {
    consequence = `It is not a refusal. The approval ends as “${closeReasonLabel(closeReason)}” and the ticket stays open. ${agentName} and the other approvers are e-mailed to carry on${notifyRequester ? `, and so is ${requesterWho}` : `; ${requesterWho} is not e-mailed`}.`;
  } else if (decision === 'escalate') {
    consequence = `You are handed off — ${approval?.nextTier?.approverNames?.join(', ') || 'the next tier'} decide from here and your note goes with it.`;
  } else {
    consequence = 'They become the final approver. You are handed off and your note goes with it.';
  }
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-4 min-[800px]:items-center" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <div className="absolute inset-0 bg-slate-900/55 backdrop-blur-[2px]" onClick={busy ? undefined : onCancel} aria-hidden="true" />
      {/* Neville, 26 Oct 2026: a long list of conditions pushed the buttons off the
          screen and the sheet could not scroll. The body scrolls; the buttons stay. */}
      <div className={`relative flex max-h-[calc(100dvh-2rem)] w-full flex-col rounded-2xl ${conditions?.length || String(note || conditionNote || '').length > 300 ? 'max-w-2xl' : 'max-w-md'} border border-border bg-card shadow-soft motion-on:animate-scaleIn`}>
        <div className="settings-scrollbar flex min-h-0 flex-1 items-start gap-3 overflow-y-auto overscroll-contain p-5 pb-3" data-testid="confirm-body">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-100">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h4 id="confirm-title" className="text-base font-bold text-foreground">{v.title}</h4>
            <p className="mt-1 text-sm text-muted-foreground">
              You are about to <span className="font-semibold text-foreground">{decision === 'approved' ? (conditions?.length ? 'approve on conditions' : 'approve') : decision === 'rejected' ? 'mark as not approved' : decision === 'closed' ? 'close the approval on' : decision}</span>{' '}
              <span className="font-mono font-semibold text-foreground">{ref}</span>{forWhom}{amountLabel ? <> · <span className="font-semibold text-foreground">{amountLabel}</span></> : null}.
            </p>
            <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">{consequence}</p>
            {conditions?.length ? (
              <ol className="mt-2 list-decimal space-y-1 rounded-lg border border-amber-200 bg-amber-50/70 py-2 pl-8 pr-3 text-[13px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100" data-testid="confirm-conditions">
                {conditions.map((c, i) => <li key={i} className="whitespace-pre-wrap">{c}</li>)}
              </ol>
            ) : conditionNote && (
              <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[13px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
                <span className="font-semibold">Condition:</span> {conditionNote}
              </p>
            )}
            {note && (
              <p className="mt-2 whitespace-pre-wrap rounded-lg border border-border/60 bg-muted/60 px-3 py-2 text-[13px] text-foreground/85">
                <span className="font-semibold">Your note:</span> {note}
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border/70 px-5 py-3">
          <button type="button" onClick={onCancel} disabled={busy} className="tp-focus-ring rounded-[10px] border border-border bg-card px-3.5 py-2 text-[13px] font-semibold text-foreground hover:bg-muted">Go back</button>
          <button
            ref={first}
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={`tp-focus-ring inline-flex items-center gap-1.5 rounded-[10px] px-4 py-2 text-[13px] font-semibold text-white disabled:opacity-60 ${v.tone}`}
          >
            {busy ? <Activity className="h-4 w-4 animate-spin" aria-hidden="true" /> : <v.Icon className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />}
            {busy ? 'Working…' : v.cta}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Recipient chips for a question: who gets it (To) and who is copied (Cc). */
export function AudienceChips({ mode, participants, selfEmail, picked, onToggle }) {
  const self = String(selfEmail || '').toLowerCase();
  const requester = participants?.requester || null;
  const agent = participants?.agent || null;
  const chain = (participants?.approvers || []).filter((a) => a?.email && a.email.toLowerCase() !== self);
  const dedupe = (list) => {
    const seen = new Set(); const out = [];
    for (const p of list) { if (!p?.email) continue; const k = p.email.toLowerCase(); if (seen.has(k) || k === self) continue; seen.add(k); out.push({ ...p, email: k }); }
    return out;
  };
  const to = mode === 'requester' ? dedupe([requester]) : dedupe([agent, ...chain]);
  const cc = mode === 'requester' ? dedupe([agent, ...chain]).filter((p) => !to.some((t) => t.email === p.email)) : [];
  const Chip = ({ p, bucket }) => {
    const on = picked[p.email] !== false;
    return (
      <button
        type="button"
        role="checkbox"
        aria-checked={on}
        onClick={() => onToggle(p.email)}
        title={p.email}
        className={`tp-focus-ring inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors ${on
          ? (bucket === 'to' ? 'border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-100' : 'border-border bg-muted/60 text-foreground')
          : 'border-dashed border-border bg-transparent text-muted-foreground line-through'}`}
      >
        <span className={`grid h-3.5 w-3.5 place-items-center rounded-full border ${on ? 'border-current' : 'border-muted-foreground/40'}`}>{on && <Check className="h-2.5 w-2.5" strokeWidth={3} aria-hidden="true" />}</span>
        {p.name || p.email}
        {p.role && <span className="text-[10px] uppercase tracking-wide opacity-70">{p.role}</span>}
      </button>
    );
  };
  if (!to.length && !cc.length) return null;
  return (
    <div className="mt-2 space-y-1.5 text-[12px]" data-testid="audience-chips">
      {to.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="w-6 shrink-0 font-semibold uppercase tracking-wide text-muted-foreground">To</span>
          {to.map((p) => <Chip key={p.email} p={p} bucket="to" />)}
        </div>
      )}
      {cc.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="w-6 shrink-0 font-semibold uppercase tracking-wide text-muted-foreground">Cc</span>
          {cc.map((p) => <Chip key={p.email} p={p} bucket="cc" />)}
        </div>
      )}
    </div>
  );
}

export default function ApprovalComposer({
  approval,
  participants = null,
  selfEmail = null,
  signatureHtml = null,
  forwardCandidates = [],
  onDecide,
  onAsk,
  onHandoff,
  disabled = false,
  minHeight = 260,
  compact = false,
  showShortcuts = true,
  footer = null,
  // false = the viewer may hand the request on but not decide it (an admin who
  // is not the named approver, 17 Sep 2026): only Forward / Escalate tabs show.
  canDecide = true,
  // The choice the approver already made in the e-mail (?intent=), e.g. 'rejected'.
  initialTab = null,
  // QA 10-30 #8: agents who can be @mentioned in the note ({ id, name, photoUrl, away }).
  mentionPeople = null,
  // 'choices' (Approvals page option A, 7 Oct 2026): the four decisions as a
  // 2x2 grid of buttons and Forward / Escalate as quiet links, no outer card —
  // the row it sits in is the card. 'tabs' is the ticket page's tab bar.
  layout = 'tabs',
}) {
  const tt = useTicketTime();
  const [tab, setTab] = useState(() => {
    const fallback = canDecide ? 'approved' : 'forward';
    if (!initialTab) return fallback;
    if (!canDecide && ['approved', 'rejected', 'condition', 'closed'].includes(initialTab)) return fallback;
    if (initialTab === 'question' && typeof onAsk !== 'function') return fallback;
    return initialTab;
  });
  // 23 Sep 2026: the Forward picker grabbed focus on mount, which opened its
  // list and scrolled the ticket page to the bottom. Focus only follows a click.
  const [tabChosen, setTabChosen] = useState(false);
  const [note, setNote] = useState('');
  const [noteHtml, setNoteHtml] = useState('');
  const [submitting, setSubmitting] = useState(null);
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(null); // { decision, note, noteHtml, conditionNote, toEmail, toName, amountLabel }
  // QA 10-01 #5: a question stays internal unless the approver chooses to
  // bring the requester in — the safer default, listed first.
  const [askMode, setAskMode] = useState('internal');
  const [picked, setPicked] = useState({});
  // QA 09-18 #1: off by default — the requester hears the verdict from the agent.
  const [notifyRequester, setNotifyRequester] = useState(false);
  // 29 Oct 2026: why an approval is closed without a decision.
  const [closeReason, setCloseReason] = useState('not_needed');
  // 29 Oct 2026: off = a plain reply (thanks, an update) that waits for nothing.
  const [expectAnswer, setExpectAnswer] = useState(true);
  const [showSignature, setShowSignature] = useState(false);
  // @mentions picked in the note; sent only if the name is still in the text.
  const [mentions, setMentions] = useState([]);
  const mentionIds = (body) => mentions
    .filter((p) => String(body || '').toLowerCase().includes(`@${String(p.name || '').toLowerCase().split(/\s+/)[0]}`))
    .map((p) => p.id);
  // 26 Oct 2026: conditions are a list. Changing them starts from the current ones.
  const currentConditions = readConditions(approval?.conditions);
  const answersIn = conditionsWaitingOn(approval?.conditions, approval?.status) === 'approver';
  // Neville, 26 Oct 2026: a request that comes back after an earlier "approved
  // with condition" starts from those conditions, not an empty list.
  const earlier = !currentConditions && approval?.earlierConditions?.items?.length ? approval.earlierConditions : null;
  const [conds, setConds] = useState(() => (currentConditions ? currentConditions.items.map((i) => i.text) : earlier ? [...earlier.items] : ['']));
  const condList = conds.map((c) => c.trim()).filter(Boolean);
  const editorRef = useRef(null);
  // Full screen (27 Oct 2026, Vahid): approval notes are often a whole e-mail
  // conversation, so the composer opens as a large dialog with the same rich
  // editor as the ticket's reply box. The choices, recipients and buttons come
  // with it; Esc or the toolbar button brings it back.
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, [expanded]);
  const toggleExpanded = () => {
    setExpanded((v) => !v);
    setTimeout(() => editorRef.current?.focus?.(), 0);
  };
  const text = note.trim();
  const hasNote = text.length > 0;
  const busy = Boolean(submitting) || disabled;
  const canEscalate = Boolean(approval?.canEscalate) && typeof onHandoff === 'function';
  const canForward = typeof onHandoff === 'function';
  const canAsk = typeof onAsk === 'function';
  const tabs = useMemo(() => TABS
    .filter((t) => (t.key === 'escalate' ? canEscalate : t.key === 'forward' ? canForward : t.key === 'question' ? canAsk : canDecide))
    .map((t) => {
      if (t.key === 'condition' && currentConditions) return { ...t, label: 'Change conditions' };
      if (t.key === 'approved' && answersIn) return { ...t, label: 'Accept the answers' };
      return t;
    }), [canEscalate, canForward, canAsk, canDecide, currentConditions, answersIn]);

  // Decline and Ask from the e-mail need words, so the editor is ready for them.
  useEffect(() => {
    if (tab === initialTab && (initialTab === 'rejected' || initialTab === 'question')) editorRef.current?.focus();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on mount
  }, []);

  const clear = () => { setNote(''); setNoteHtml(''); setExpanded(false); setMentions([]); };
  const rich = () => (text && isRichContent(noteHtml) ? noteHtml : null);

  const stage = useCallback((decision) => {
    if (busy) return;
    if (!canDecide && ['approved', 'rejected', 'condition', 'closed'].includes(decision)) return;
    if (decision === 'rejected' && !text) {
      setError('Add the reason — the agents read it and pass it on.');
      setTab('rejected');
      editorRef.current?.focus();
      return;
    }
    if (decision === 'closed' && closeReason === 'other' && !text) {
      setError('Say why it is closed — the agent reads it.');
      setTab('closed');
      editorRef.current?.focus();
      return;
    }
    if (decision === 'condition' && !condList.length) {
      setError('Write at least one condition — each one is answered by the technician.');
      return;
    }
    setError(null);
    if (decision === 'condition') {
      setPending({ decision: 'approved', note: text || null, noteHtml: rich(), conditions: condList, conditionNote: condList.join('\n'), conditionNoteHtml: null, amountLabel: approval?.amountLabel || null, notifyRequester: false });
      return;
    }
    setPending({ decision, note: text || null, noteHtml: rich(), conditionNote: null, amountLabel: approval?.amountLabel || null, notifyRequester, ...(decision === 'closed' ? { closeReason } : {}) });
  }, [busy, text, noteHtml, approval, canDecide, notifyRequester, conds, closeReason]); // eslint-disable-line react-hooks/exhaustive-deps

  const runDecision = useCallback(async (p) => {
    setSubmitting(p.decision);
    try {
      const ids = mentionIds(p.note);
      await onDecide(p.decision, p.note || null, p.noteHtml || null, { conditionNote: p.conditionNote || null, conditionNoteHtml: p.conditionNoteHtml || null, ...(p.conditions ? { conditions: p.conditions } : {}), notifyRequester: p.notifyRequester === true, ...(p.closeReason ? { closeReason: p.closeReason } : {}), ...(ids.length ? { mentions: ids } : {}) });
      setPending(null);
      clear();
    } catch (err) {
      setPending(null);
      setError(err?.response?.data?.message || err?.message || 'Could not record your decision. Check your connection and try again.');
    } finally {
      setSubmitting(null);
    }
  }, [onDecide, mentions]); // eslint-disable-line react-hooks/exhaustive-deps

  const ask = useCallback(async () => {
    if (busy) return;
    if (!text) {
      setError(expectAnswer ? 'Type your question first — it is sent by e-mail and the answer lands back here.' : 'Type your reply first.');
      editorRef.current?.focus();
      return;
    }
    setError(null);
    setSubmitting('question');
    try {
      const self = String(selfEmail || '').toLowerCase();
      const chain = (participants?.approvers || []).filter((a) => a?.email && a.email.toLowerCase() !== self);
      const all = askMode === 'requester'
        ? { to: [participants?.requester], cc: [participants?.agent, ...chain] }
        : { to: [participants?.agent, ...chain], cc: [] };
      const emails = (list) => [...new Set(list.filter((p) => p?.email).map((p) => p.email.toLowerCase()).filter((e) => e !== self && picked[e] !== false))];
      const ids = mentionIds(text);
      const payload = { kind: expectAnswer ? 'question' : 'comment', mode: askMode, bodyText: text, bodyHtml: rich(), ...(ids.length ? { mentions: ids } : {}) };
      if (participants) { payload.to = emails(all.to); payload.cc = emails(all.cc).filter((e) => !payload.to.includes(e)); }
      if (participants && payload.to.length === 0 && payload.cc.length === 0) {
        setError('Pick at least one person to send the question to.');
        return;
      }
      await onAsk(payload);
      clear();
      setPicked({});
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Could not send your question. Try again.');
    } finally {
      setSubmitting(null);
    }
  }, [busy, text, noteHtml, askMode, picked, participants, selfEmail, onAsk, expectAnswer, mentions]); // eslint-disable-line react-hooks/exhaustive-deps

  const confirm = useCallback(async () => {
    if (!pending) return;
    if (pending.decision === 'escalate' || pending.decision === 'forward') {
      setSubmitting(pending.decision);
      try {
        await onHandoff({ mode: pending.decision, note: pending.note, toEmail: pending.toEmail || null });
        setPending(null);
        setTab('approved');
      } catch (err) {
        setPending(null);
        setError(err?.response?.data?.message || err?.message || 'Could not hand this off. Try again.');
      } finally {
        setSubmitting(null);
      }
      return;
    }
    await runDecision(pending);
  }, [pending, onHandoff, runDecision]);

  // A / R shortcuts open the confirmation — only outside the editor, no modifier, no sheet open.
  useEffect(() => {
    if (!showShortcuts || typeof window === 'undefined') return undefined;
    const onKey = (event) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target) || pending || tab === 'escalate' || tab === 'forward') return;
      const key = String(event.key || '').toLowerCase();
      if (key === 'a') { event.preventDefault(); setTab('approved'); stage('approved'); }
      else if (key === 'r') {
        event.preventDefault();
        if (hasNote) { setTab('rejected'); stage('rejected'); }
        else { setTab('rejected'); setError('Add the reason — the agents read it and pass it on.'); editorRef.current?.focus(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stage, hasNote, pending, tab, showShortcuts]);

  const expires = approval?.expiresAt ? tt.day(approval.expiresAt) : null;
  const isHandoff = tab === 'escalate' || tab === 'forward';
  const isDecision = tab === 'approved' || tab === 'condition' || tab === 'rejected' || tab === 'closed';

  const choices = layout === 'choices';
  const CHOICE_TONE = {
    approved: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/45 dark:bg-emerald-500/15 dark:text-emerald-200',
    condition: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/45 dark:bg-emerald-500/15 dark:text-emerald-200',
    question: 'border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-500/45 dark:bg-violet-500/15 dark:text-violet-200',
    closed: 'border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-500/45 dark:bg-sky-500/15 dark:text-sky-200',
    rejected: 'border-red-300 bg-red-50 text-red-800 dark:border-red-500/45 dark:bg-red-500/15 dark:text-red-200',
  };
  const pick = (key) => { setTab(key); setTabChosen(true); setError(null); };

  const body = (
    <section
      aria-labelledby="composer-heading"
      className={expanded
        ? 'tp-card fixed inset-0 z-50 flex flex-col overflow-y-auto settings-scrollbar p-4 shadow-soft sm:inset-4 sm:rounded-xl sm:p-5 lg:inset-x-[max(1.5rem,calc(50vw_-_40rem))]'
        : compact || choices ? '' : 'mt-5'}
      data-testid="approval-composer"
      role={expanded ? 'dialog' : undefined}
      aria-modal={expanded || undefined}
      onKeyDown={expanded ? (e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !pending) { e.preventDefault(); setExpanded(false); }
      } : undefined}
    >
      {expanded && (
        <div className="mb-3 flex items-start gap-3 border-b border-border/70 pb-3" data-testid="composer-fullscreen-header">
          <div className="min-w-0 flex-1">
            {approval?.categoryName && <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">{approval.categoryName}</p>}
            <p className="truncate text-[15px] font-semibold text-foreground">
              {approval?.subject || approval?.categoryName || 'Approval'}
              {approval?.ticketRef && <span className="ml-2 font-mono text-[12px] font-normal text-primary">{approval.ticketRef}</span>}
            </p>
          </div>
          <button type="button" onClick={toggleExpanded} className="tp-focus-ring inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
            <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" /> Exit full screen
          </button>
        </div>
      )}
      <div className={choices || expanded ? '' : `rounded-2xl border border-border bg-card shadow-subtle ${compact ? '' : 'min-[800px]:shadow-soft'}`}>
        {choices ? (
          <div role="tablist" aria-label="What do you want to do?" data-testid="approval-choices">
            <h3 id="composer-heading" className="mb-2 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Your decision</h3>
            <div className="grid grid-cols-2 gap-2">
              {tabs.filter((t) => t.key !== 'escalate' && t.key !== 'forward' && t.key !== 'closed').map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.key}
                  onClick={() => pick(t.key)}
                  disabled={busy}
                  className={`tp-focus-ring inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3 py-2 text-left text-[13px] font-semibold transition-colors ${tab === t.key ? CHOICE_TONE[t.key] : 'border-border bg-card text-foreground/85 hover:bg-muted/60'}`}
                >
                  <t.Icon className="h-3.5 w-3.5 flex-shrink-0" strokeWidth={2.25} aria-hidden="true" />
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div role="tablist" aria-label="What do you want to do?" className="flex flex-wrap items-end gap-x-1 border-b border-border px-2 pt-1">
            <h3 id="composer-heading" className="sr-only">Your decision</h3>
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => { setTab(t.key); setTabChosen(true); setError(null); }}
                disabled={busy}
                className={`tp-focus-ring -mb-px inline-flex items-center gap-1.5 border-b-2 px-2.5 py-2 text-[13px] font-semibold transition-colors ${tab === t.key ? t.active : 'border-transparent text-muted-foreground hover:text-foreground'}`}
              >
                <t.Icon className="h-3.5 w-3.5" strokeWidth={2.25} aria-hidden="true" />
                {t.label}
                {showShortcuts && t.key === 'approved' && <Kbd>A</Kbd>}
                {showShortcuts && t.key === 'rejected' && <Kbd>R</Kbd>}
              </button>
            ))}
          </div>
        )}

        <div className={choices ? 'pt-3' : compact ? 'px-3 py-3' : 'px-4 py-4 min-[800px]:px-[18px]'}>
          {isHandoff ? (
            <HandoffPanel
              mode={tab}
              compact={compact}
              autoFocus={tabChosen}
              people={forwardCandidates}
              nextTierName={approval?.nextTier?.name || null}
              nextTierNames={approval?.nextTier?.approverNames || []}
              onCancel={() => setTab('approved')}
              onSubmit={async ({ mode, note: hn, toEmail }) => {
                const target = forwardCandidates.find((p) => p.email === toEmail);
                setPending({ decision: mode, note: hn, toEmail, toName: target?.name || null, amountLabel: approval?.amountLabel || null });
              }}
            />
          ) : (
            <>
              {tab === 'question' && (
                <div className="mb-3 rounded-xl border border-violet-200/80 bg-violet-50/50 p-2.5 dark:border-violet-500/25 dark:bg-violet-500/10">
                  <div role="radiogroup" aria-label="Who should answer?" className="flex flex-wrap gap-1.5">
                    {[
                      { k: 'internal', label: 'Ask the approvers / agent only', hint: 'The requester is not copied', Icon: Lock },
                      { k: 'requester', label: 'Ask the requester', hint: 'Cc the agent and the approvers', Icon: Users },
                    ].map((m) => (
                      <button
                        key={m.k}
                        type="button"
                        role="radio"
                        aria-checked={askMode === m.k}
                        onClick={() => { setAskMode(m.k); setPicked({}); }}
                        className={`tp-focus-ring inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[12.5px] ${askMode === m.k ? 'border-violet-400 bg-card text-foreground shadow-subtle dark:border-violet-400/60' : 'border-transparent text-muted-foreground hover:bg-card/70'}`}
                      >
                        <m.Icon className={`h-3.5 w-3.5 ${askMode === m.k ? 'text-violet-600 dark:text-violet-300' : ''}`} aria-hidden="true" />
                        <span>
                          <span className="block font-semibold">{m.label}</span>
                          <span className="block text-[11px] opacity-75">{m.hint}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                  {participants && (
                    <AudienceChips mode={askMode} participants={participants} selfEmail={selfEmail} picked={picked} onToggle={(e) => setPicked((p) => ({ ...p, [e]: p[e] === false }))} />
                  )}
                  <label className="mt-2 flex cursor-pointer items-start gap-2 text-[12.5px]" data-testid="expect-answer">
                    <input
                      type="checkbox"
                      className="tp-focus-ring mt-0.5 h-4 w-4 shrink-0 rounded border-input accent-[hsl(var(--primary))]"
                      checked={expectAnswer}
                      onChange={(e) => setExpectAnswer(e.target.checked)}
                      disabled={busy}
                    />
                    <span>
                      <span className="font-semibold text-foreground">Wait for an answer</span>
                      <span className="block text-[11.5px] text-muted-foreground">
                        {expectAnswer
                          ? (askMode === 'requester' ? 'A question: the request is on hold until they answer.' : 'A question: the answer lands back here.')
                          : 'A reply, e.g. thanks or an update. Nothing is put on hold; the request stays with you to decide.'}
                      </span>
                    </span>
                  </label>
                  <p className="mt-2 text-[11.5px] text-muted-foreground">
                    {askMode === 'requester'
                      ? 'One e-mail in the ticket’s conversation, with your signature; everyone ticked is copied and you are too. They answer with a normal reply. The request shows “question sent” until the answer arrives.'
                      : 'Internal: the requester never sees this exchange. The request stays with you; the requester sees “waiting on approver”.'}
                  </p>
                </div>
              )}

              {answersIn && tab !== 'question' && (
                <ConditionsReview conditions={approval.conditions} className="mb-3" />
              )}
              {answersIn && tab === 'approved' && (
                <p className="mb-2 text-[12.5px] text-muted-foreground">Approving accepts these answers. The agreed conditions go out with your approval.</p>
              )}

              {tab === 'closed' && (
                <div className="mb-3" data-testid="close-panel">
                  <p className="mb-2 text-[12.5px] text-muted-foreground">
                    Neither a yes nor a no. The approval ends with the reason you pick, the ticket stays open, and {approval?.requestedByName || 'the agent'} is e-mailed to carry on.
                  </p>
                  <div role="radiogroup" aria-label="Why is it closed?" className="flex flex-wrap gap-x-4 gap-y-1.5">
                    {CLOSE_REASON_OPTIONS.map((r) => (
                      <label key={r.key} className="inline-flex cursor-pointer items-center gap-1.5 text-[13px] text-foreground">
                        <input
                          type="radio"
                          name="close-reason"
                          value={r.key}
                          checked={closeReason === r.key}
                          onChange={() => { setCloseReason(r.key); if (error) setError(null); }}
                          disabled={busy}
                          className="tp-focus-ring h-4 w-4 accent-[hsl(var(--primary))]"
                        />
                        {r.label}
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {tab === 'condition' && (
                <div className="mb-3">
                  <p className="mb-2 text-[12.5px] text-muted-foreground">
                    Not approved yet: {approval?.requestedByName || 'the technician'} answers each condition, can or can&apos;t be met and how, and the answers come back to you to decide.
                    {currentConditions ? ' Edit, add or remove conditions; unchanged ones keep their answers.' : ''}
                  </p>
                  {earlier && (
                    <div className="mb-2 border-l-2 border-amber-400 pl-3 text-[12.5px] text-muted-foreground dark:border-amber-500/60" data-testid="earlier-conditions">
                      <p>
                        Filled in from the conditions {earlier.setByName || 'the approver'} set{earlier.setAt ? ` on ${tt.day(earlier.setAt)}` : ''}. Edit or remove any that no longer apply.
                      </p>
                      {earlier.lead && <p className="mt-1 italic">“{earlier.lead}”</p>}
                    </div>
                  )}
                  <ConditionsEditor value={conds} onChange={(v) => { setConds(v); if (error) setError(null); }} disabled={busy} autoFocus={tabChosen} />
                </div>
              )}

              <RichTextEditor
                ref={editorRef}
                value={noteHtml}
                onChange={({ html, text: t }) => { setNoteHtml(html); setNote(t); if (error) setError(null); }}
                placeholder={PLACEHOLDER[tab] || PLACEHOLDER.approved}
                ariaLabel={tab === 'question' ? (expectAnswer ? 'Your question' : 'Your reply') : tab === 'condition' ? 'Note for the technician' : tab === 'rejected' ? 'Reason it is not approved' : tab === 'closed' ? 'What happened' : 'Decision note'}
                minHeight={expanded ? 360 : tab === 'condition' ? 96 : compact ? Math.min(minHeight, 160) : minHeight}
                className={`border-input bg-card shadow-subtle ${expanded ? 'min-h-[45vh]' : ''}`}
                expanded={expanded}
                onToggleExpand={toggleExpanded}
                mentionPeople={Array.isArray(mentionPeople) && mentionPeople.length ? mentionPeople : null}
                onMention={(person) => setMentions((list) => (list.some((x) => x.id === person.id) ? list : [...list, person]))}
              />

              {isDecision && signatureHtml && (
                <div className="mt-2">
                  <button
                    type="button"
                    onClick={() => setShowSignature((v) => !v)}
                    aria-expanded={showSignature}
                    className="tp-focus-ring inline-flex items-center gap-1 rounded text-[12px] font-medium text-muted-foreground hover:text-foreground"
                  >
                    <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showSignature ? 'rotate-180' : ''}`} aria-hidden="true" />
                    Your signature goes under the decision
                  </button>
                  {showSignature && (
                    <div className="mt-1.5 rounded-lg border border-border/70 bg-muted/40 px-3 py-2" data-testid="signature-preview">
                      <SafeHtml html={signatureHtml} className="text-[12.5px] text-foreground/85" preferThemed />
                      <p className="mt-1 text-[11px] text-muted-foreground">Edit it under your profile signature in Ticket Pulse.</p>
                    </div>
                  )}
                </div>
              )}

              {isDecision && tab !== 'condition' && (
                <label
                  data-testid="notify-requester"
                  className={`mt-3 flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 transition-colors ${notifyRequester ? 'border-primary/50 bg-primary/5 dark:bg-primary/10' : 'border-border bg-muted/30 hover:bg-muted/50'}`}
                >
                  <input
                    type="checkbox"
                    className="tp-focus-ring mt-0.5 h-5 w-5 shrink-0 rounded border-input text-primary accent-[hsl(var(--primary))]"
                    checked={notifyRequester}
                    onChange={(e) => setNotifyRequester(e.target.checked)}
                    disabled={busy}
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 text-[13.5px] font-semibold text-foreground">
                      <Mail className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      Also e-mail the requester{approval?.requesterName ? `, ${approval.requesterName}` : ''}
                    </span>
                    <span className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">
                      {tab === 'closed'
                        ? (notifyRequester ? 'They are told the approval is closed, with your note.' : 'Off: only the agents on this request are told. The agent tells the requester.')
                        : notifyRequester
                          ? 'They receive the verdict and your note by e-mail.'
                          : 'Off: the verdict and your note go to the agents on this request only. The agent tells the requester.'}
                    </span>
                  </span>
                </label>
              )}

              {error && (
                <p role="alert" className="mt-2.5 flex items-start gap-1.5 text-sm text-red-700 dark:text-red-200">
                  <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </p>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-2.5">
                {tab === 'approved' && (
                  <button type="button" onClick={() => stage('approved')} disabled={busy} aria-keyshortcuts={showShortcuts ? 'a' : undefined} className="tp-focus-ring inline-flex items-center gap-1.5 rounded-[10px] bg-emerald-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">
                    {submitting === 'approved' ? <Activity className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />}
                    {submitting === 'approved' ? 'Approving…' : answersIn ? 'Accept and approve' : 'Approve'}
                    {showShortcuts && submitting !== 'approved' && <Kbd onSolid>A</Kbd>}
                  </button>
                )}
                {tab === 'condition' && (
                  <button type="button" onClick={() => stage('condition')} disabled={busy || !condList.length} className="tp-focus-ring inline-flex items-center gap-1.5 rounded-[10px] bg-emerald-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">
                    {submitting === 'approved' ? <Activity className="h-4 w-4 animate-spin" aria-hidden="true" /> : <PenLine className="h-4 w-4" aria-hidden="true" />}
                    {submitting === 'approved' ? 'Sending…' : `Send ${condList.length === 1 ? 'the condition' : 'the conditions'} to ${approval?.requestedByName || 'the technician'}`}
                  </button>
                )}
                {tab === 'rejected' && (
                  <button type="button" onClick={() => stage('rejected')} disabled={busy || !hasNote} aria-keyshortcuts={showShortcuts ? 'r' : undefined} aria-describedby={!hasNote ? 'reject-helper' : undefined} className="tp-focus-ring inline-flex items-center gap-1.5 rounded-[10px] bg-red-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-red-700 disabled:opacity-60">
                    {submitting === 'rejected' ? <Activity className="h-4 w-4 animate-spin" aria-hidden="true" /> : <X className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />}
                    {submitting === 'rejected' ? 'Saving…' : 'Not approved'}
                    {showShortcuts && submitting !== 'rejected' && <Kbd onSolid>R</Kbd>}
                  </button>
                )}
                {tab === 'closed' && (
                  <button type="button" onClick={() => stage('closed')} disabled={busy || (closeReason === 'other' && !hasNote)} className="tp-focus-ring inline-flex items-center gap-1.5 rounded-[10px] bg-sky-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-sky-700 disabled:opacity-60">
                    {submitting === 'closed' ? <Activity className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CircleMinus className="h-4 w-4" aria-hidden="true" />}
                    {submitting === 'closed' ? 'Closing…' : 'Close the approval'}
                  </button>
                )}
                {tab === 'question' && (
                  <button type="button" onClick={ask} disabled={busy} className="tp-focus-ring inline-flex items-center gap-1.5 rounded-[10px] bg-violet-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-violet-700 disabled:opacity-60">
                    {submitting === 'question' ? <Activity className="h-4 w-4 animate-spin" aria-hidden="true" /> : <MessageCircleQuestion className="h-4 w-4" aria-hidden="true" />}
                    {submitting === 'question' ? 'Sending…' : !expectAnswer ? 'Send the reply' : askMode === 'requester' ? 'Send to the requester' : 'Send to the approvers / agent'}
                  </button>
                )}
                {tab === 'rejected' && !hasNote && <span id="reject-helper" className="text-xs text-muted-foreground">Add the reason to continue</span>}
                {tab === 'condition' && !condList.length && <span className="text-xs text-muted-foreground">Write at least one condition</span>}
                {tab === 'closed' && closeReason === 'other' && !hasNote && <span className="text-xs text-muted-foreground">Say why to continue</span>}
              </div>
            </>
          )}

          {choices && canDecide && (
            <p className="mt-3 border-t border-border/70 pt-2 text-[12px] text-muted-foreground" data-testid="approval-close-link">
              Neither a yes nor a no?{' '}
              <button type="button" onClick={() => pick('closed')} disabled={busy} className={`tp-focus-ring rounded font-medium hover:underline ${tab === 'closed' ? 'text-foreground' : 'text-sky-700 dark:text-sky-300'}`}>Close the approval</button>
            </p>
          )}
          {choices && (canForward || canEscalate) && (
            <p className={`${canDecide ? 'mt-1' : 'mt-3 border-t border-border/70 pt-2'} text-[12px] text-muted-foreground`} data-testid="approval-handoff-links">
              Not yours to decide?{' '}
              {canForward && <button type="button" onClick={() => pick('forward')} disabled={busy} className={`tp-focus-ring rounded font-medium hover:underline ${tab === 'forward' ? 'text-foreground' : 'text-primary'}`}>Forward</button>}
              {canForward && canEscalate && ' · '}
              {canEscalate && <button type="button" onClick={() => pick('escalate')} disabled={busy} className="tp-focus-ring rounded font-medium text-amber-700 hover:underline dark:text-amber-300">Escalate</button>}
            </p>
          )}

          {(footer || expires || approval?.approverEmail) && (
            <p className="mt-2.5 text-xs text-muted-foreground">
              {footer || <>Sent to {approval?.approverEmail || 'you'}{expires ? ` · link expires ${expires}` : ''} · decisions ask you to confirm first</>}
            </p>
          )}
        </div>
      </div>

      {pending && (
        <ConfirmSheet pending={pending} approval={approval} busy={Boolean(submitting)} onConfirm={confirm} onCancel={() => setPending(null)} />
      )}
    </section>
  );
  // Full screen moves it into a portal on <body>, so no transformed ancestor traps the fixed panel.
  if (!expanded || typeof document === 'undefined') return body;
  return createPortal(
    <>
      <div className="fixed inset-0 z-40 bg-slate-950/45" aria-hidden="true" onClick={() => setExpanded(false)} />
      {body}
    </>,
    document.body,
  );
}
