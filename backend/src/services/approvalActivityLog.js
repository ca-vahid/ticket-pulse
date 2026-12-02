/**
 * QA 12-01 #3 — the approval audit trail on a ticket's Activity.
 *
 * "Approval requests are not visible in the activity: who requested what, and
 * what happened then." Every approval lifecycle step writes ONE
 * ticket_activities row that reads on its own: `performedBy` is the person's
 * name, `details` carries the ids (approvalId, requestGroupId), the people
 * involved as { name, email }, and `summary` — one plain sentence built here
 * so the Activity tab, exports and the API all say the same thing.
 *
 * Row types (activityType):
 *   approval_requested            someone asked for approval
 *   approval_approved / _rejected / _closed / approval_decision_changed
 *   approval_superseded           sibling approvers no longer needed (one row per group)
 *   approval_escalated / approval_forwarded
 *   approval_clarification_requested / approval_resubmitted
 *   approval_conditions_set / approval_conditions_answered
 *   approval_message              a question / answer / comment on the conversation
 *   approval_question_reminder    a reminder about an unanswered question
 *   approval_cancelled / approval_deleted
 *   approval_closed (via ticket_closed) is written by approvalTicketCloseService.
 *
 * Never throws: an audit row that cannot be written is logged and skipped.
 */
import ticketActivityRepository from './ticketActivityRepository.js';
import logger from '../utils/logger.js';
import { closeReasonLabel } from '../utils/approvalCloseReasons.js';

export const APPROVAL_EXCERPT_CHARS = 200;

/** First ~200 characters of a message, whitespace collapsed, with an ellipsis when cut. */
export function excerpt(text, max = APPROVAL_EXCERPT_CHARS) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

const lc = (v) => String(v || '').trim().toLowerCase();
const looksLikeEmail = (s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(s || '').trim());

/** { name, email } for a person; a missing name falls back to the address's local part. */
export function person(email, name = null) {
  const e = lc(email);
  const n = String(name || '').trim();
  return { name: n && !looksLikeEmail(n) ? n : (e ? e.split('@')[0] : n || null), email: e || null };
}

/** "Ana", "Ana and Ben", "Ana, Ben and Cy". */
export function namesOf(people = []) {
  const names = (Array.isArray(people) ? people : []).map((p) => (typeof p === 'string' ? p : p?.name || p?.email)).filter(Boolean);
  if (names.length <= 1) return names[0] || '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

const VIA_WORDS = {
  app: 'in Ticket Pulse',
  link: 'from the e-mail link',
  email: 'by e-mail reply',
  teams: 'from Teams',
};
const viaWords = (via) => (VIA_WORDS[via] ? ` ${VIA_WORDS[via]}` : '');
const what = (d) => (d?.category ? `"${d.category}"` : 'the approval');
const quoted = (text) => (text ? `: "${excerpt(text)}"` : '');
const money = (d) => (d?.amount !== undefined && d?.amount !== null ? ` (${d.amountCurrency || 'CAD'} ${d.amount})` : '');
const VERDICT_WORDS = { approved: 'approved', rejected: 'declined', closed: 'closed' };
/** "Ari Moss's approval" / "Ari Moss's and Kim Vale's approvals". */
const theirApprovals = (people = []) => {
  const owners = (Array.isArray(people) ? people : []).map((p) => (typeof p === 'string' ? p : p?.name || p?.email)).filter(Boolean).map((n) => `${n}'s`);
  if (!owners.length) return 'the other approvals are';
  return `${namesOf(owners)} ${owners.length === 1 ? 'approval is' : 'approvals are'}`;
};

/** One plain sentence for an approval activity row (exported for tests and backfills). */
export function approvalActivitySummary(type, d = {}, performedBy = null) {
  const by = performedBy || d.byName || 'Someone';
  switch (type) {
  case 'approval_requested':
    return `${by} asked ${namesOf(d.approverPeople || d.approvers) || 'the approvers'} to approve ${what(d)}${money(d)}${quoted(d.note)}`;
  case 'approval_approved':
    return `${by} approved ${what(d)}${viaWords(d.via)}${d.condition ? ' with conditions' : ''}${quoted(d.note)}`;
  case 'approval_rejected':
    return `${by} declined ${what(d)}${viaWords(d.via)}${quoted(d.note)}`;
  case 'approval_closed':
    if (d.via === 'ticket_closed') return Number(d.closed) > 1 ? `The ticket closed, so ${d.closed} open approvals were cancelled` : 'The ticket closed, so the open approval was cancelled';
    return `${by} closed ${what(d)} without a decision${d.closeReason ? ` (${closeReasonLabel(d.closeReason).toLowerCase()})` : ''}${viaWords(d.via)}${quoted(d.note)}`;
  case 'approval_decision_changed':
    return `${by} changed the decision on ${what(d)} from ${VERDICT_WORDS[d.changedFrom] || d.changedFrom} to ${VERDICT_WORDS[d.to] || d.to}${quoted(d.note)}`;
  case 'approval_superseded':
    return `${d.decidedByName || by} ${d.verdict === 'closed' ? 'closed the request' : VERDICT_WORDS[d.verdict] || 'decided'}, so ${theirApprovals(d.people)} no longer needed`;
  case 'approval_escalated':
    if (d.kind === 'auto') return `${by} approved up to their limit; ${what(d)} went on to ${d.toTierName || `tier ${d.toTier}`} (${namesOf(d.toPeople || d.to)}) automatically`;
    return `${by} escalated ${what(d)} to ${d.toTierName || `tier ${d.toTier}`} (${namesOf(d.toPeople || d.to)})${quoted(d.note)}`;
  case 'approval_forwarded':
    return `${by} forwarded ${what(d)} to ${namesOf(d.toPeople || d.to)}${quoted(d.note)}`;
  case 'approval_clarification_requested':
    return `${by} asked ${d.requestedByName || d.requestedBy || 'the requester'} for more information${quoted(d.note)}`;
  case 'approval_resubmitted':
    return `${by} answered and sent ${what(d)} back to ${d.approverName || d.approverEmail || 'the approver'}${quoted(d.note)}`;
  case 'approval_conditions_set':
    return `${by} set ${(d.conditions || []).length === 1 ? 'a condition' : `${(d.conditions || []).length || 'some'} conditions`} on ${what(d)}${viaWords(d.via)}`;
  case 'approval_conditions_answered':
    return `${by} answered the conditions on ${what(d)}${d.cantMeet ? ` (${d.cantMeet} can't be met as asked)` : ''}`;
  // Review (QA 12-01): never the message text — an internal question is for
  // the approvers and the agent only, and these rows go out through the API.
  // The words live on the ticket note.
  case 'approval_message': {
    const toWho = namesOf(d.toPeople);
    const internal = d.audience === 'internal' ? ' (seen only by approvers and the agent)' : '';
    const what = d.kind === 'question'
      ? `asked ${toWho ? `${toWho} ` : ''}a question`
      : d.kind === 'answer' ? `answered${toWho ? ` ${toWho}` : ''}` : `commented${toWho ? ` to ${toWho}` : ''}`;
    return `${by} ${what}${internal}${viaWords(d.via)}`;
  }
  case 'approval_question_reminder':
    return `Reminder ${d.reminder} of ${d.maxReminders || 3} sent to ${d.recipient?.name || d.recipient?.email || 'the person asked'}${d.channels?.length ? ` (${d.channels.join(' and ')})` : ''} about ${d.askedByName ? `${d.askedByName}'s` : 'an unanswered'} question`;
  case 'approval_cancelled':
    return d.via === 'merge'
      ? `${d.cancelled || 'The'} pending approval${d.cancelled === 1 ? '' : 's'} cancelled: the ticket was merged into ${d.mergedInto}`
      : `${by} cancelled ${what(d)}`;
  case 'approval_deleted':
    return `${by} deleted ${what(d)} (${d.removed || 0} approver row${d.removed === 1 ? '' : 's'} removed)`;
  default:
    return `${by}: ${type.replace(/^approval_/, '').replace(/_/g, ' ')}`;
  }
}

/**
 * Write one approval activity row. `details.summary` is filled in unless the
 * caller gave one. Never throws; returns the row or null.
 */
export async function recordApprovalActivity({ ticketId, type, performedBy, performedAt = new Date(), details = {} }) {
  if (!ticketId || !type) return null;
  const by = String(performedBy || 'Ticket Pulse').slice(0, 255);
  const full = { ...details };
  if (!full.summary) full.summary = approvalActivitySummary(type, full, by);
  try {
    return await ticketActivityRepository.create({ ticketId: Number(ticketId), activityType: type, performedBy: by, performedAt, details: full });
  } catch (err) {
    logger.warn(`Approval activity ${type} for ticket ${ticketId} not written (non-fatal): ${err.message}`);
    return null;
  }
}

/**
 * An activity row's details as the public API returns them (review, QA
 * 12-01): approval rows never carry message text out — an internal question
 * is for the approvers and the agent only. The writers no longer store it;
 * this drops any `excerpt` on approval_* rows defensively.
 */
export function publicActivityDetails(a, { privateNotes = true } = {}) {
  const details = a?.details || null;
  if (!details || typeof details !== 'object' || !String(a?.activityType || '').startsWith('approval_')) return details;
  const rest = { ...details };
  delete rest.excerpt;
  // A credential that may not read private notes gets no approval free text
  // either: request/decision notes and the quoted tail of the summary go.
  if (!privateNotes) {
    for (const k of ['note', 'requestNote', 'decisionNote', 'conditionNote', 'reason']) delete rest[k];
    if (typeof rest.summary === 'string') rest.summary = rest.summary.replace(/:\s*"[\s\S]*$/, '').trim();
  }
  return rest;
}

export default { recordApprovalActivity, publicActivityDetails, approvalActivitySummary, excerpt, person, namesOf };
