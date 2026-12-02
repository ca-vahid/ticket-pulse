/**
 * QA 12-01 #3 — approval steps on a ticket's Activity tab.
 *
 * "Approval requests are not visible in the activity: who requested what, and
 * what happened then." Each approval_* ticket_activities row becomes one line
 * that reads on its own, from its `details` (written by the backend's
 * approvalActivityLog.js — every field is optional; older rows carry less).
 * The actor (performedBy) is printed by the row, so the words here start with
 * the verb: "asked Sam Lee and Ana Ruiz to approve Laptop purchase (CAD 1200)".
 *
 * When the row carries `details.summary` (the backend's one sentence) that is
 * the line, without the actor's name in front; the wording here is the
 * fallback for older rows.
 *
 * Approval rows are part of the ticket's story: never machine activity, so
 * they stay with "Hide machine activity" ticked — except reminders.
 *
 * Returns { verb, from?, to?, reason?, detail?, extra?, outcome?, actor?, machine }
 * or null for a type this file does not know (the caller keeps its fallback).
 */
import { closeReasonLabel } from './approvalCloseReasons';

const s = (v) => (v === null || v === undefined ? '' : String(v).trim());
const lc = (v) => s(v).toLowerCase();

/** "Ana", "Ana and Ben", "Ana, Ben and Cy" — names, else e-mail addresses. */
export function peopleNames(list) {
  const names = (Array.isArray(list) ? list : (list ? [list] : []))
    .map((p) => (typeof p === 'string' ? s(p) : s(p?.name) || s(p?.email)))
    .filter(Boolean);
  const unique = [...new Set(names)];
  if (unique.length <= 1) return unique[0] || '';
  return `${unique.slice(0, -1).join(', ')} and ${unique[unique.length - 1]}`;
}

const personName = (p) => (typeof p === 'string' ? s(p) : s(p?.name) || s(p?.email));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** " via e-mail" for a decision made from the e-mail (reply or its link). */
function viaWords(via) {
  const v = lc(via);
  if (v === 'email' || v === 'link' || v === 'mail') return ' via e-mail';
  if (v === 'teams') return ' from Teams';
  return '';
}

function amountWords(d) {
  if (d.amount === null || d.amount === undefined || d.amount === '') return '';
  return ` (${d.amountCurrency || 'CAD'} ${d.amount})`;
}

const VERDICT = { approved: 'Approved', rejected: 'Declined', closed: 'Closed' };

/** The `summary` the backend wrote, without the actor's name in front. */
function summaryWithoutActor(d, performedBy) {
  const sum = s(d.summary);
  if (!sum) return '';
  const by = s(performedBy);
  if (by && sum.toLowerCase().startsWith(`${by.toLowerCase()} `)) return sum.slice(by.length + 1);
  return sum;
}

function messageRow(kind, d) {
  const text = s(d.excerpt) || s(d.note) || s(d.bodyText) || null;
  const to = peopleNames(d.toPeople || d.to || d.toNames || d.askedPeople);
  const via = viaWords(d.via);
  const internal = lc(d.audience) === 'internal' ? 'Internal: the requester does not see it' : null;
  if (kind === 'question') {
    return { verb: `asked ${to || 'someone'} a question${via}`, detail: text, extra: internal ? [internal] : [] };
  }
  if (kind === 'answer') {
    return { verb: `answered${to ? ` ${to}` : ''}${via}`, detail: text, extra: internal ? [internal] : [] };
  }
  return { verb: `commented${via}`, detail: text, extra: internal ? [internal] : [] };
}

const squash = (v) => s(v).replace(/\s+/g, ' ').toLowerCase();

/**
 * The backend's `details.summary` is the preferred line (one sentence the
 * Activity tab, exports and the API share). The row's own pieces stay for the
 * details pane, minus what the sentence already says.
 */
function preferSummary(row, d, performedBy) {
  // A row shown under its own actor ("Ticket Pulse" for superseded copies)
  // keeps the whole sentence: the name at its start is the decider, not the actor.
  const sentence = row?.actor ? s(d.summary) : summaryWithoutActor(d, performedBy);
  if (!row || !sentence) return row;
  const said = squash(sentence);
  const inSentence = (v) => {
    const n = squash(v);
    return Boolean(n) && said.includes(n.length > 120 ? n.slice(0, 120) : n);
  };
  // A quoted note is cut at ~200 characters in the sentence: keep the full one.
  const detail = row.detail && (!inSentence(row.detail) || squash(row.detail).length > 195) ? row.detail : null;
  return {
    ...row,
    verb: sentence,
    from: null,
    to: null,
    reason: row.reason && !inSentence(row.reason) ? row.reason : null,
    detail,
    fromSummary: true,
  };
}

export function approvalHistoryRow(type, details, performedBy) {
  const t = String(type || '');
  if (!t.startsWith('approval_')) return null;
  const d = details && typeof details === 'object' ? details : {};
  return preferSummary(ownApprovalRow(t, d, performedBy), d, performedBy);
}

function ownApprovalRow(t, d, performedBy) {
  const cat = s(d.category) || s(d.categoryName);
  const note = s(d.note) || null;
  switch (t) {
  case 'approval_requested': {
    const who = peopleNames(d.approverPeople?.length ? d.approverPeople : d.approvers);
    const verb = cat
      ? `asked ${who || 'the approvers'} to approve ${cat}${amountWords(d)}`
      : `asked ${who || 'the approvers'} for approval${amountWords(d)}`;
    const extra = [];
    if (d.notified === false) extra.push('The approvers were not e-mailed');
    if (Array.isArray(d.skippedTiers) && d.skippedTiers.length) extra.push(`Started past ${d.skippedTiers.join(' / ')}`);
    return { verb, detail: note, extra, outcome: 'asked' };
  }
  case 'approval_approved':
    return { verb: `approved${cat ? ` ${cat}` : ''}${d.condition ? ' with a condition' : ''}${viaWords(d.via)}`, detail: note, extra: d.condition ? [`Condition: ${s(d.condition)}`] : [], outcome: 'approved' };
  case 'approval_rejected':
    return { verb: `declined${cat ? ` ${cat}` : ''}${viaWords(d.via)}`, detail: note, outcome: 'rejected' };
  case 'approval_closed':
    return { verb: `closed ${cat || 'the approval'} without a decision${viaWords(d.via)}`, reason: d.closeReason ? closeReasonLabel(d.closeReason) : null, detail: note };
  case 'approval_decision_changed':
    return {
      verb: `changed the decision${cat ? ` on ${cat}` : ''}`,
      from: VERDICT[d.changedFrom] || s(d.changedFrom) || null,
      to: VERDICT[d.to] || s(d.to) || null,
      detail: note,
      outcome: d.to === 'approved' ? 'approved' : d.to === 'rejected' ? 'rejected' : null,
    };
  case 'approval_superseded': {
    // UI review 12-01: "<name> approved, so <x>'s approval is no longer needed".
    const people = Array.isArray(d.people) ? d.people : [];
    const who = peopleNames(people);
    const decider = s(d.decidedByName) || personName(d.decidedBy) || s(performedBy) || 'An approver';
    const decided = { approved: 'approved', rejected: 'declined', closed: 'closed it' }[d.verdict] || 'decided';
    return {
      verb: `${decider} ${decided}, so ${who ? `${who}'s approval is` : 'the other approvals are'} no longer needed`,
      actor: 'Ticket Pulse',
    };
  }
  case 'approval_escalated':
  case 'approval_forwarded':
  case 'approval_handed_off': {
    const to = peopleNames(d.toPeople?.length ? d.toPeople : d.to);
    const auto = d.kind === 'auto' || d.auto === true;
    const tier = s(d.toTierName) || (d.toTier ? `tier ${d.toTier}` : '');
    return {
      verb: `sent it on to ${to || (tier || 'the next approver')}`,
      reason: auto ? `over their limit${tier ? `, to ${tier}` : ''}` : (t === 'approval_escalated' && tier && to ? tier : null),
      detail: note,
      extra: Array.isArray(d.steppedAside) && d.steppedAside.length ? [`${peopleNames(d.steppedAside)} stepped aside`] : [],
    };
  }
  case 'approval_clarification_requested':
    return { verb: `asked ${s(d.requestedByName) || personName(d.requestedBy) || 'the requester'} a question${viaWords(d.via)}`, detail: note };
  case 'approval_resubmitted':
    return {
      verb: `answered and sent it back to ${s(d.approverName) || s(d.approverEmail) || 'the approver'}`,
      detail: note,
      extra: d.question ? [`Question: ${s(d.question)}`] : [],
    };
  case 'approval_conditions_set': {
    const list = Array.isArray(d.conditions) ? d.conditions.map(s).filter(Boolean) : [];
    return {
      verb: `approved${cat ? ` ${cat}` : ''} with ${list.length === 1 ? 'a condition' : list.length ? `${list.length} conditions` : 'conditions'}${viaWords(d.via)}`,
      detail: list.length === 1 ? list[0] : list.length ? list.map((c, i) => `${i + 1}. ${c}`).join('\n') : note,
      extra: list.length && note ? [`Note: ${note}`] : [],
    };
  }
  case 'approval_conditions_answered': {
    const cant = Number(d.cantMeet) || 0;
    const answers = Array.isArray(d.answers) ? d.answers : [];
    return {
      verb: `answered the conditions${cat ? ` on ${cat}` : ''}`,
      reason: cant ? `${cant} can't be met as asked` : null,
      extra: answers.map((a) => [s(a?.condition), a?.response === 'cant_meet' ? "can't be met as asked" : null, s(a?.answer) || null].filter(Boolean).join(' · ')).filter(Boolean),
    };
  }
  case 'approval_message':
    return messageRow(lc(d.kind) || 'comment', d);
  case 'approval_question':
    return messageRow('question', d);
  case 'approval_answer':
    return messageRow('answer', d);
  case 'approval_comment':
    return messageRow('comment', d);
  case 'approval_question_reminder':
  case 'approval_reminder_sent':
  case 'approval_reminder': {
    const who = personName(d.recipient) || peopleNames(d.toPeople || d.to) || s(d.recipientName) || 'someone';
    const n = Number(d.reminder);
    return {
      verb: `reminded ${who} about an unanswered question`,
      reason: Number.isFinite(n) && n > 0 ? `reminder ${n} of ${Number(d.maxReminders) || 3}` : null,
      detail: s(d.excerpt) || null,
      extra: Array.isArray(d.channels) && d.channels.length ? [`By ${d.channels.join(' and ')}`] : [],
      machine: true,
    };
  }
  case 'approval_cancelled':
    if (d.via === 'merge') {
      const n = Number(d.cancelled) || 0;
      return { verb: `cancelled ${n ? plural(n, 'pending approval') : 'the pending approvals'}: the ticket was merged${d.mergedInto ? ` into ${d.mergedInto}` : ''}` };
    }
    return { verb: `cancelled the approval request${cat ? ` for ${cat}` : ''}`, detail: note };
  case 'approval_deleted':
    return { verb: `deleted the approval request${cat ? ` for ${cat}` : ''}`, detail: s(d.requestNote) || note };
  case 'approval_expired':
    return { verb: `${cat ? `the ${cat} approval` : 'the approval'} expired`, detail: note };
  default: {
    // A type added later: the backend's own sentence, else its name in words.
    const words = summaryWithoutActor(d, performedBy) || t.replace(/^approval_/, 'approval ').replace(/_/g, ' ');
    return { verb: words, detail: note };
  }
  }
}

export default { approvalHistoryRow, peopleNames };
