/**
 * What the AI follow-up checks may read about a ticket (10 Dec 2026), from
 * the conversation itself. Shared by:
 *   - the "confirmed done" reading of a reply on a waiting ticket
 *     (requesterReplyReopenService._readConfirmDone): what we last sent the
 *     requester, and the owner's internal notes since our last reply;
 *   - "who owes the next step?" before a requester reminder goes out, and the
 *     "done but not told" sweep (followUpNudgeService).
 *
 * One read of the ticket's newest thread entries, classified here in plain
 * JavaScript (so it reads the same under a partial Prisma mock). Never
 * throws: a read that fails gives an empty context, and every caller then
 * behaves as before (the reply reopens, the reminder goes out, no nudge).
 *
 * Kinds of entry:
 *   requester message   public, written by the requester (incoming / author requester)
 *   agent reply         public reply or FreshService public_reply by a person (not system)
 *   workflow e-mail     a workflow's e-mail to the requester, recorded in the
 *                       thread as a system reply (rawPayload.kind 'workflow_email')
 *   internal note       note / private_note by a person (never Ticket Pulse's own lines)
 */
import prisma from './prisma.js';
import { ownWords } from './autoHelpOutcomes.js';

/** How many of the newest entries one read looks at. */
export const CONTEXT_ENTRY_WINDOW = 60;
/** At most this many internal notes go to the model, newest kept. */
export const MAX_NOTES = 5;
const CHARS = Object.freeze({ reply: 1200, note: 700, requester: 600, workflow: 800, subject: 200 });
const PRIVATE_EVENT_TYPES = new Set(['note', 'private_note', 'forward']);
const NOTE_EVENT_TYPES = new Set(['note', 'private_note']);
const AGENT_REPLY_EVENT_TYPES = new Set(['reply', 'public_reply']);
const ENTRY_SELECT = Object.freeze({
  id: true, ticketId: true, source: true, eventType: true, authorType: true, incoming: true, isPrivate: true, visibility: true,
  actorName: true, bodyText: true, bodyHtml: true, content: true, occurredAt: true, rawPayload: true,
});

const soft = (fn, fallback = null) => Promise.resolve().then(fn).catch(() => fallback);

function plain(entry) {
  const text = entry?.bodyText || entry?.content || String(entry?.bodyHtml || '').replace(/<[^>]*>/g, ' ');
  return String(text || '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

const squash = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);

export function isPrivateEntry(e) {
  return e?.isPrivate === true || e?.visibility === 'private' || PRIVATE_EVENT_TYPES.has(e?.eventType);
}

export function isRequesterMessage(e) {
  if (!e || isPrivateEntry(e) || e.authorType === 'system' || e.source === 'freshservice_activity') return false;
  return e.incoming === true || e.authorType === 'requester';
}

export function isWorkflowEmail(e) {
  return Boolean(e) && e.authorType === 'system' && e.eventType === 'reply' && !isPrivateEntry(e)
    && e.rawPayload?.kind === 'workflow_email' && e.rawPayload?.toRequester !== false;
}

export function isAgentReply(e) {
  if (!e || isPrivateEntry(e) || e.incoming === true) return false;
  if (e.authorType === 'requester' || e.authorType === 'system' || e.source === 'freshservice_activity') return false;
  return AGENT_REPLY_EVENT_TYPES.has(e.eventType) && Boolean(plain(e).trim());
}

/**
 * Actor names that are never a person writing a note (Ticket Pulse's own
 * lines, workflow notes). ONE list for the JavaScript rule below and the
 * sweep's SQL (followUpNudgeService.candidatesSql: `NOT ILIKE ALL`), so the
 * two never disagree.
 */
export const NON_PERSON_NOTE_ACTOR_PREFIXES = Object.freeze(['Ticket Pulse', 'Notification workflow', 'Workflow:']);
/** The same list as ILIKE patterns. */
export const NON_PERSON_NOTE_ACTOR_PATTERNS = Object.freeze(NON_PERSON_NOTE_ACTOR_PREFIXES.map((p) => `${p.replace(/[\\%_]/g, (c) => `\\${c}`)}%`));
export const NOTE_EVENT_TYPE_LIST = Object.freeze(['note', 'private_note']);

function nonPersonActor(name) {
  const n = String(name || '').trim().toLowerCase();
  return NON_PERSON_NOTE_ACTOR_PREFIXES.some((p) => n.startsWith(p.toLowerCase()));
}

/** A person's internal note — never Ticket Pulse's own lines, workflow notes or approval notes. */
export function isInternalNote(e) {
  if (!e || !NOTE_EVENT_TYPES.has(e.eventType)) return false;
  if (e.authorType === 'system' || e.authorType === 'requester' || e.incoming === true) return false;
  if (nonPersonActor(e.actorName)) return false;
  return Boolean(plain(e).trim());
}

const at = (e) => new Date(e.occurredAt).getTime();
const byNewest = (a, b) => (at(b) - at(a)) || (Number(b.id) - Number(a.id));

function view(e, kind) {
  if (!e) return null;
  const max = CHARS[kind] || 800;
  const text = kind === 'reply' || kind === 'requester' ? (ownWords(plain(e)) || plain(e)) : plain(e);
  return {
    id: e.id,
    at: new Date(e.occurredAt),
    by: e.actorName || null,
    text: squash(text, max),
    ...(kind === 'workflow' ? { workflowName: e.rawPayload?.workflowName || null, subject: e.rawPayload?.subject || null } : {}),
  };
}

/**
 * Classify a ticket's entries (newest first or any order). Pure. `before` (a
 * Date or entry) limits everything to entries that came before it — the
 * reply being read, so the reply itself is never its own context.
 * Returns { lastAgentReply, lastWorkflowEmail, lastOutbound, notesSinceReply,
 *           newestNote, lastRequesterMessage, requesterAfter(date) }.
 */
export function classifyEntries(entries = [], { before = null, beforeId = null } = {}) {
  const limit = before ? new Date(before).getTime() : null;
  const list = (entries || [])
    .filter((e) => e && e.occurredAt && Number.isFinite(at(e)))
    .filter((e) => (beforeId === null || Number(e.id) !== Number(beforeId)))
    .filter((e) => limit === null || at(e) <= limit)
    .sort(byNewest);
  const lastAgentReply = list.find(isAgentReply) || null;
  const lastWorkflowEmail = list.find(isWorkflowEmail) || null;
  const lastRequester = list.find(isRequesterMessage) || null;
  const replyAt = lastAgentReply ? at(lastAgentReply) : null;
  const notes = list.filter((e) => isInternalNote(e) && (replyAt === null || at(e) > replyAt));
  const outbound = [lastAgentReply, lastWorkflowEmail].filter(Boolean).sort(byNewest)[0] || null;
  return {
    lastAgentReply: view(lastAgentReply, 'reply'),
    lastWorkflowEmail: view(lastWorkflowEmail, 'workflow'),
    lastOutbound: outbound ? { kind: outbound === lastAgentReply ? 'agent_reply' : 'workflow_email', id: outbound.id, at: new Date(outbound.occurredAt) } : null,
    // Oldest first for reading, the newest MAX_NOTES kept.
    notesSinceReply: notes.slice(0, MAX_NOTES).reverse().map((e) => view(e, 'note')),
    newestNote: view(notes[0] || list.find(isInternalNote) || null, 'note'),
    lastRequesterMessage: view(lastRequester, 'requester'),
  };
}

/** The ticket's newest entries (soft: [] when they cannot be read). */
export async function recentEntries(ticketId, { take = CONTEXT_ENTRY_WINDOW } = {}) {
  const rows = await soft(() => prisma.ticketThreadEntry.findMany({
    where: { ticketId: Number(ticketId) },
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    take,
    select: ENTRY_SELECT,
  }), []);
  return Array.isArray(rows) ? rows : [];
}

/** The newest status change (who moved it where, when), or null. */
export async function lastStatusChange(ticketId) {
  const row = await soft(() => prisma.ticketActivity.findFirst({
    where: { ticketId: Number(ticketId), activityType: 'status_changed' },
    orderBy: [{ performedAt: 'desc' }, { id: 'desc' }],
    select: { performedAt: true, performedBy: true, details: true },
  }));
  if (!row) return null;
  const d = row.details && typeof row.details === 'object' ? row.details : {};
  return {
    from: d.oldStatus || d.from || null,
    to: d.newStatus || d.to || null,
    at: row.performedAt ? new Date(row.performedAt) : null,
    by: row.performedBy || null,
  };
}

/** The whole context for one ticket. Never throws. */
export async function loadFollowUpContext(ticketId, { before = null, beforeId = null, withStatus = true } = {}) {
  const entries = await recentEntries(ticketId);
  const ctx = classifyEntries(entries, { before, beforeId });
  ctx.statusChange = withStatus ? await lastStatusChange(ticketId) : null;
  return ctx;
}

const day = (d) => {
  const t = d ? new Date(d) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toISOString().slice(0, 10) : 'unknown date';
};

/** The tags the context blocks use (the model's fence strips them from the data). */
export const CONTEXT_TAGS = Object.freeze(['our_last_message', 'agent_reply', 'internal_note', 'status_change', 'requester_message', 'workflow_email', 'ticket_subject', 'requester_reply']);
const TAG_RE = new RegExp(`<\\s*/?\\s*(?:${CONTEXT_TAGS.join('|')})[^>]*>`, 'gi');

/** Untrusted text with every context tag taken out, so it can not close or open a block. */
export function fenceText(value) {
  return String(value ?? '').replace(TAG_RE, ' ');
}

const block = (tag, header, text) => `<${tag}>\n${fenceText(header)}\n${fenceText(text)}\n</${tag}>`;

/**
 * The context as fenced blocks for a prompt. Pure. `parts` picks what goes in:
 *   ourLastMessage  the newest thing we sent the requester (agent reply or workflow e-mail)
 *   agentReply      our last public reply (also when a workflow e-mail was newer)
 *   notes           internal notes since our last public reply
 *   status          the newest status change
 *   requester       the requester's last message before our last reply
 */
export function contextBlocks(ctx = {}, {
  ourLastMessage = false, agentReply = true, notes = true, status = false, requester = false,
} = {}) {
  const out = [];
  if (requester && ctx.lastRequesterMessage) {
    out.push(block('requester_message', `The requester wrote (${day(ctx.lastRequesterMessage.at)}):`, ctx.lastRequesterMessage.text));
  }
  if (ourLastMessage && ctx.lastOutbound?.kind === 'workflow_email' && ctx.lastWorkflowEmail) {
    const wf = ctx.lastWorkflowEmail;
    out.push(block('our_last_message', `Our last message to the requester: an automatic e-mail${wf.workflowName ? ` from the workflow "${squash(wf.workflowName, 120)}"` : ''} (${day(wf.at)}):`, wf.text));
  } else if (ourLastMessage && ctx.lastAgentReply) {
    out.push(block('our_last_message', `Our last message to the requester: a reply by ${ctx.lastAgentReply.by || 'an agent'} (${day(ctx.lastAgentReply.at)}):`, ctx.lastAgentReply.text));
  }
  const replyAlreadyShown = ourLastMessage && ctx.lastOutbound?.kind === 'agent_reply';
  if (agentReply && ctx.lastAgentReply && !replyAlreadyShown) {
    out.push(block('agent_reply', `Our last public reply to the requester, by ${ctx.lastAgentReply.by || 'an agent'} (${day(ctx.lastAgentReply.at)}):`, ctx.lastAgentReply.text));
  }
  if (notes) {
    for (const n of ctx.notesSinceReply || []) {
      out.push(block('internal_note', `Internal note by ${n.by || 'an agent'} (${day(n.at)}), never seen by the requester:`, n.text));
    }
  }
  if (status && ctx.statusChange?.to) {
    const s = ctx.statusChange;
    out.push(block('status_change', `Status changed${s.from ? ` from "${squash(s.from, 60)}"` : ''} to "${squash(s.to, 60)}" by ${s.by || 'someone'} (${day(s.at)}).`, ''));
  }
  return out;
}

export default {
  classifyEntries, recentEntries, lastStatusChange, loadFollowUpContext, contextBlocks, fenceText,
  isAgentReply, isInternalNote, isRequesterMessage, isWorkflowEmail, isPrivateEntry,
};
