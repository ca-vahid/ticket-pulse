/**
 * Teams notifications (plans/TEAMS_NOTIFICATIONS_PLAN.md, 30 Sep 2026).
 *
 * Ticket events → the people who care → their own choices → a Teams card in
 * their personal chat with the Ticket Pulse bot. Replaces FreshService
 * ServiceBot's pings, plus: never about your own action, silent while away,
 * quiet hours, per-ticket mute, bursts coalesced into one card, a daily
 * digest, approvals decided from the card (with a confirm step), an optional
 * team-channel feed and Teams bell notifications for urgent items.
 *
 * Entry points:
 *  - onTicketEvent(eventContext)   ← ticketLifecycleNotificationService (every ticket event)
 *  - notifyApproval({...})         ← ticketApprovalService._emailApprover
 *  - handleActivity(activity)      ← POST /api/teams/messages (the bot endpoint)
 *  - agent + admin APIs            ← routes/teams.routes.js
 * Nothing here ever throws into the ticket pipeline.
 */
import { requesterTitle } from '../utils/requesterTitle.js';
import { isAwayLeave } from '../utils/leaveKinds.js';
import { requestedFor } from './approvalRequestedFor.js';
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import bot from '../integrations/teamsBotClient.js';
import { ticketCard, approvalCard, digestCard, textCard, EVENT_META, OUTCOMES, htmlToCardMarkdown, textToCardMarkdown } from './teamsCards.js';
import { plainTextOut } from '../utils/htmlText.js';
import { resolvePublicBaseUrl } from '../utils/publicBaseUrl.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import { isOnCallNow } from './urgentResponse/onCallNow.js';
import { findNoteImages, noteImagePath, noteTextForPreview, noteTextWithoutMarkers, tokenFromDecisionUrl } from './approvalNoteImages.js';
import { closeReasonLabel, closedByTicketClose } from '../utils/approvalCloseReasons.js';
import { myOpenTickets, openTicketScopes } from './myOpenTickets.js';
import {
  cleanTimes, digestSlotsFor, isDigestTime, optedExtraTimes, planDigest, sinceSummary, workspaceDigestTimes,
} from './teamsDigestSlots.js';

/**
 * What an agent can choose from. mode: 'teams' | 'digest' | 'off'.
 * modes (optional): the only choices that row offers. offeredBy (optional):
 * the workspace switch (Settings → Teams) that must be on for the row to show
 * and for anything to be sent.
 */
export const EVENTS = [
  { key: 'assigned', label: 'A ticket is assigned to me', group: 'My tickets', mode: 'teams' },
  { key: 'requester_replied', label: 'The requester replies on my ticket', group: 'My tickets', mode: 'teams' },
  { key: 'teammate_update', label: 'Someone else adds a note or reply on my ticket', group: 'My tickets', mode: 'teams' },
  { key: 'status_changed', label: 'Someone else changes the status of my ticket', group: 'My tickets', mode: 'off' },
  { key: 'reopened', label: 'My ticket is reopened', group: 'My tickets', mode: 'teams' },
  { key: 'park_woke', label: 'A parked ticket of mine wakes up', group: 'My tickets', mode: 'teams' },
  { key: 'unassigned_from_me', label: 'My ticket is reassigned to someone else', group: 'My tickets', mode: 'teams' },
  { key: 'sla_pre_breach', label: 'SLA about to breach on my ticket', group: 'Deadlines', mode: 'teams' },
  { key: 'sla_breach', label: 'SLA breached on my ticket', group: 'Deadlines', mode: 'teams' },
  { key: 'approval_waiting', label: 'An approval is waiting for my decision', group: 'Approvals', mode: 'teams' },
  // QA 12-01: a question on an approval asked of me (sent by notifyApprovalQuestion,
  // also as the reminder while it waits). No Digest: a digest would be late.
  { key: 'approval_question', label: 'Someone on an approval asks me a question', group: 'Approvals', mode: 'teams', modes: ['teams', 'off'] },
  { key: 'group_unassigned', label: 'A new unassigned ticket arrives in my groups', group: 'My team', mode: 'off' },
  // Availability (QA 10-13 #6) — sent by services/availability/availabilityTeams.js.
  { key: 'av_submitted', label: 'My time-away request is booked or sent for approval', group: 'Time away', mode: 'teams' },
  { key: 'av_decided', label: 'My time-away request is approved, denied or cancelled by someone else', group: 'Time away', mode: 'teams' },
  { key: 'av_reminder', label: 'A reminder the working day before my time away starts', group: 'Time away', mode: 'teams' },
  { key: 'av_approval_waiting', label: 'A time-away request is waiting for my approval', group: 'Time away', mode: 'teams' },
  // QA 11-17 #4 / QA 11-19 #1: survey results (Ticket Pulse survey and
  // FreshService CSAT). Always offered for my own tickets, Teams by default;
  // "Everyone's" only for admins, and only where Settings → Teams allows it
  // (surveyResults). Sent by teamsExtraNotices.js, never by _onTicketEvent.
  { key: 'survey_result', label: 'A survey result comes in', group: 'Surveys', mode: 'teams' },
  // QA 11-17 #3: once, when my on-call period starts. No Digest: a digest would be late.
  { key: 'on_call_start', label: "I'm on call this week", group: 'On call', mode: 'teams', modes: ['teams', 'off'], offeredBy: 'onCallNotice' },
];

/**
 * Rows that are gone but whose stored choices still count (QA 11-19 #1).
 * The key stays valid in stored prefs, and its deliveries still render, but
 * it is never offered or sent. A person (or workspace) with no saved value
 * for `replacedBy` keeps what they chose for the old row; read time only,
 * nothing is migrated.
 */
export const RETIRED_EVENTS = [
  // QA 10-21 #2 "The requester rates my ticket in the survey" (Teams for my own tickets).
  { key: 'survey_response', label: 'The requester rates my ticket in the survey', replacedBy: 'survey_result' },
];
const CARRIED_FROM = new Map(RETIRED_EVENTS.map((e) => [e.replacedBy, e.key]));
const EVENT_KEYS = new Set([...EVENTS, ...RETIRED_EVENTS].map((e) => e.key));
const MODES = new Set(['teams', 'digest', 'off']);
const EVENT_MODES = new Map([...EVENTS, ...RETIRED_EVENTS].map((e) => [e.key, new Set(e.modes || MODES)]));
const modeOk = (key, v) => Boolean(EVENT_MODES.get(key)?.has(v));
// Rows another sender delivers: _onTicketEvent maps them (the phone follows
// the same choice) but never sends a Teams card for them itself.
const SENT_ELSEWHERE = new Set(['survey_result']);
export const SURVEY_SCOPES = ['mine', 'all'];

/** The rows a person sees in this workspace: the ones its switches offer. */
export function offeredEvents(ws = {}) {
  return EVENTS.filter((e) => !e.offeredBy || ws?.[e.offeredBy] === true);
}

export const DEFAULT_OPTIONS = {
  respectAway: true, // silent on leave / outside work hours (urgent still comes)
  urgentBypassesQuiet: true, // urgent (P4 / SLA breach) comes through quiet hours
  groupMinPriority: 3, // group_unassigned: High and above
  dailyDigest: false,
  digestTime: '08:00',
  // QA 10-15 #5: the urgency page offers requesters a Teams chat with me.
  // Personal opt-in only: a workspace default can never turn it on.
  requesterTeamsChat: false,
  // QA 11-17 #2: the extra workspace digest times this person switched on.
  digestSlots: [],
  // QA 11-17 #4: whose survey results; 'all' only counts for admins (QA 11-19 #1),
  // checked on save and on every send.
  surveyScope: 'mine',
};
const PERSONAL_ONLY_OPTIONS = ['requesterTeamsChat', 'digestSlots', 'surveyScope'];

/** Ticket event type → [preference key, recipient kind]. Shared with webPushService. */
export const EVENT_MAP = {
  'ticket.assigned': [['assigned', 'assignee']],
  'ticket.reassigned': [['assigned', 'assignee'], ['unassigned_from_me', 'previous']],
  'ticket.reply_received': [['requester_replied', 'assignee']],
  'ticket.note_added': [['teammate_update', 'assignee']],
  'ticket.public_reply_added': [['teammate_update', 'assignee']],
  'ticket.status_changed': [['status_changed', 'assignee']],
  'ticket.resolved_closed': [['status_changed', 'assignee']],
  'ticket.reopened': [['reopened', 'assignee']],
  'ticket.woke': [['park_woke', 'assignee']],
  'ticket.sla_pre_breach': [['sla_pre_breach', 'assignee']],
  'ticket.sla_breach': [['sla_breach', 'assignee']],
  'ticket.created': [['group_unassigned', 'group']],
  // Not a workflow trigger: sent by notifyTicketFeedback() when a survey is
  // answered. QA 11-19 #1: under "A survey result comes in". The Teams card
  // comes from teamsExtraNotices (SENT_ELSEWHERE); this entry is for the phone.
  'ticket.feedback_received': [['survey_result', 'assignee']],
};

const COALESCE_MS = 45_000;
const SNOOZE_MS = 4 * 3600 * 1000;
const MUTE_FOREVER = new Date('2999-01-01T00:00:00Z');
const PRIORITY_WORD = { 1: 'Low', 2: 'Medium', 3: 'High', 4: 'Urgent' };

const baseUrl = () => resolvePublicBaseUrl({ warn: (m) => logger.warn(m) });
// 25 Nov 2026: ticketpulse.bgcsi.com became the main address. Cards sent before the
// switch carry the old host, and their links (with the token) must still count as ours.
const KNOWN_WEB_BASES = ['https://ticketpulse.bgcsi.com', 'https://ticketpulse.bgcsaas.com'];
/** True when `url` is a page of this app: the configured base or a known web address. */
export function isOwnAppUrl(url, base = baseUrl()) {
  const text = String(url || '');
  if (!text) return false;
  return [base, ...KNOWN_WEB_BASES].map((b) => String(b || '').replace(/\/+$/, '')).filter(Boolean)
    .some((root) => text.startsWith(`${root}/`));
}
const lc = (s) => String(s || '').trim().toLowerCase();
const fmtDue = (d, tz) => {
  if (!d) return null;
  try { return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz || 'America/Vancouver' }).format(new Date(d)); } catch { return null; }
};
function localHHMM(tz, at = new Date()) {
  try { return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz || 'America/Vancouver' }).format(at); } catch { return '12:00'; }
}
// Rows the digest card lists; the counts above them are not limited by it.
const DIGEST_ROWS = 10;

function localDay(tz, at = new Date()) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/Vancouver' }).format(at); } catch { return at.toISOString().slice(0, 10); }
}
function localWeekday(tz, at = new Date()) {
  try { return new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: tz || 'America/Vancouver' }).format(at); } catch { return 'Mon'; }
}
function inWindow(start, end, now) {
  if (!start || !end) return false;
  return start <= end ? (now >= start && now < end) : (now >= start || now < end);
}

/** Merge workspace defaults and a person's own row into one effective view. */
export function effectivePrefs(wsDefaults = null, row = null) {
  const events = {};
  // A saved choice for the row, else (QA 11-19 #1) the saved choice for the
  // retired row it replaced. A saved value on the new row always wins, even
  // an 'off' next to a 'teams' on the old row: production (19 Nov 2026) had
  // no such pair, and the 5 saved survey_result values were deliberate.
  // New saves cannot create the pair either, since the old row is no longer
  // shown or sent, so the newer, explicit choice is the one to honour.
  const saved = (src, key) => {
    if (modeOk(key, src?.[key])) return src[key];
    const old = CARRIED_FROM.get(key);
    return old && modeOk(key, src?.[old]) ? src[old] : undefined;
  };
  for (const e of EVENTS) {
    events[e.key] = saved(row?.events, e.key) ?? saved(wsDefaults?.events, e.key) ?? e.mode;
  }
  const wsOptions = { ...(wsDefaults?.options || {}) };
  for (const k of PERSONAL_ONLY_OPTIONS) delete wsOptions[k];
  return { events, options: { ...DEFAULT_OPTIONS, ...wsOptions, ...(row?.options || {}) } };
}

/** Who did it? E-mail + technician id when the event carries them. */
export function eventActor(ctx) {
  const x = ctx?.event?.extra || {};
  return {
    email: lc(x.byEmail || x.actor?.email || x.actorEmail || x.forwardedBy || ''),
    technicianId: Number(x.actor?.technicianId || x.actorTechnicianId) || null,
  };
}

/** The line of text a card shows for an event. */
function eventText(eventKey, ctx) {
  const t = ctx.ticket || {};
  const x = ctx.event?.extra || {};
  switch (eventKey) {
  case 'assigned':
  case 'group_unassigned':
    // 4.4.81: stored text that holds HTML tags reads as plain text here (the digest line).
    return plainTextOut(t.descriptionText) || '';
  case 'teammate_update':
    return plainTextOut(x.bodyText, x.bodyHtml) || (x.author ? `${x.author} added an update.` : '');
  case 'status_changed':
    return `Now ${t.status}${x.actor?.name ? ` — by ${x.actor.name}` : ''}.`;
  case 'reopened':
    return `Reopened${x.actor?.name ? ` by ${x.actor.name}` : ''}.`;
  case 'park_woke':
    return 'The park ended — it is back in your queue.';
  case 'unassigned_from_me':
    return ctx.assignedAgent?.name ? `Now with ${ctx.assignedAgent.name}.` : 'It is no longer assigned to you.';
  case 'sla_pre_breach':
    return t.dueBy ? `Due ${fmtDue(t.dueBy, ctx.workspace?.timezone)}.` : 'Due soon.';
  case 'sla_breach':
    return t.dueBy ? `Was due ${fmtDue(t.dueBy, ctx.workspace?.timezone)}.` : 'Past due.';
  case 'survey_result':
  case 'survey_response': {
    const score = Number(x.score);
    const rated = Number.isFinite(score) ? `${x.updated ? 'Changed the rating to' : 'Rated it'} ${x.label ? `${x.label} (${score} of 5)` : `${score} of 5`}` : 'Answered the survey';
    const by = ctx.requester?.name ? `${ctx.requester.name}: ` : '';
    const comment = String(x.comment || '').trim();
    return `${by}${rated}${comment ? ` — "${comment.slice(0, 400)}"` : '.'}`;
  }
  default:
    return '';
  }
}

// ------------------------------------------------------------ who is blocked (MEGA 11-14 Part C)
//
// Production, 14 days to 14 Nov 2026: 68 cards failed for 5 people with "App
// is blocked by app permission policy" - a Teams admin policy that does not
// allow the Ticket Pulse app for them. Every attempt costs a Graph look-up
// and an install call that can never work. After BACKOFF_AFTER blocked sends
// in a row, sending stops for BACKOFF_MS (a 'skipped' row, reason
// 'blocked_backoff'); a notice that has an e-mail equivalent goes by e-mail
// instead (status 'emailed'). The fix itself is the Teams admin's.

export const BLOCKED_POLICY_RE = /blocked by (?:the )?app permission polic/i;
export const BACKOFF_AFTER = 3;
export const BACKOFF_MS = 24 * 3600 * 1000;
const WEEK_MS = 7 * 86400_000;
// Skipped rows that mean "a card that should have come did not".
const MISSED_SKIPS = new Set(['disconnected', 'blocked_backoff']);

export const isBlockedByPolicy = (text) => BLOCKED_POLICY_RE.test(String(text || ''));

/**
 * Is sending to this person paused? rows: their deliveries, newest first (any
 * statuses; only real attempts - sent / failed - count).
 * @returns {{ active: boolean, streak: number, until: Date|null }}
 */
export function blockedBackoff(rows = [], now = new Date()) {
  const attempts = (rows || []).filter((r) => r.status === 'sent' || r.status === 'failed');
  let streak = 0;
  for (const r of attempts) {
    if (r.status === 'failed' && isBlockedByPolicy(r.reason)) streak += 1;
    else break;
  }
  if (streak < BACKOFF_AFTER) return { active: false, streak, until: null };
  const until = new Date(new Date(attempts[0].createdAt).getTime() + BACKOFF_MS);
  return { active: until > now, streak, until: until > now ? until : null };
}

/**
 * One person's Teams state, from their conversation row and their recent
 * deliveries (newest first; the last 7 days are counted). No schema needed.
 *   state: connected | disconnected | blocked | not_connected
 */
export function deriveTeamsStatus({ conv = null, rows = [], now = new Date() } = {}) {
  const since = now.getTime() - WEEK_MS;
  const recent = (rows || []).filter((r) => new Date(r.createdAt).getTime() >= since);
  const lastBlocked = recent.find((r) => r.status === 'failed' && isBlockedByPolicy(r.reason)) || null;
  const lastAttempt = (rows || []).find((r) => r.status === 'sent' || r.status === 'failed') || null;
  const missed7d = recent.filter((r) => r.status === 'failed' || (r.status === 'skipped' && MISSED_SKIPS.has(r.reason))).length;
  const emailedInstead7d = recent.filter((r) => r.status === 'emailed').length;
  const backoff = blockedBackoff(rows, now);
  const hasChat = Boolean(conv?.conversationId);
  let state;
  if (conv?.disconnectedAt) state = 'disconnected';
  else if (lastAttempt?.status === 'failed' && isBlockedByPolicy(lastAttempt.reason)) state = 'blocked';
  else if (!hasChat && isBlockedByPolicy(conv?.lastError)) state = 'blocked';
  else if (hasChat) state = 'connected';
  else state = 'not_connected';
  return {
    state,
    lastBlockedAt: lastBlocked?.createdAt || null,
    missed7d,
    emailedInstead7d,
    backoffUntil: backoff.active ? backoff.until : null,
    disconnectedAt: conv?.disconnectedAt || null,
    disconnectedBy: conv?.disconnectedBy || null,
  };
}

/** QA 10-01 #4: the person was disconnected by an admin - skip, never re-install. */
export class TeamsDisconnectedError extends Error {
  constructor(email) {
    super(`${email} is disconnected from Teams notifications`);
    this.name = 'TeamsDisconnectedError';
  }
}

class TeamsNotificationService {
  constructor() {
    this.pending = new Map(); // `${email}|${ticketId}` → { tech, lines, ctx, timer, urgent }
    this.nativeCache = new Map(); // workspaceId → { on, at }
    this.digestTimer = null;
  }

  // ------------------------------------------------------------ settings

  async workspaceSettings(workspaceId) {
    const row = await prisma.notificationWorkspaceSetting.findUnique({ where: { workspaceId: Number(workspaceId) } }).catch(() => null);
    const defaults = row?.defaults || { events: {}, options: {} };
    // QA 11-17: workspace-only switches ride in the same row, under
    // defaults.extras (never merged into anybody's own options).
    const extras = defaults.extras || {};
    return {
      workspaceId: Number(workspaceId),
      teamsEnabled: row?.teamsEnabled === true,
      defaults,
      channelWebhookUrl: row?.channelWebhookUrl || null,
      channelMinPriority: row?.channelMinPriority ?? 3,
      // #2: the daily digest time first (the workspace default), then the extra Pacific times.
      digestTimes: workspaceDigestTimes(defaults.options?.digestTime, extras.digestTimes),
      // #3: tell the on-call person when their on-call period starts.
      onCallNotice: extras.onCallNotice === true,
      // #4 / QA 11-19 #1: let admins choose everyone's survey results.
      surveyResults: extras.surveyResults === true,
      // QA 11-19 #1: what each row defaults to here, by the same rule a
      // person's prefs use (incl. a retired row's carried default), so the
      // Settings → Teams grid shows what agents really get.
      effectiveDefaults: effectivePrefs(defaults, null).events,
    };
  }

  async saveWorkspaceSettings(workspaceId, input = {}, actorEmail = null) {
    const cur = await this.workspaceSettings(workspaceId);
    const defaults = cleanPrefs(input.defaults ?? cur.defaults);
    const extras = { ...(cur.defaults?.extras || {}) };
    if (input.digestTimes !== undefined) {
      const list = Array.isArray(input.digestTimes) ? input.digestTimes : [];
      if (!list.length || !isDigestTime(list[0])) throw Object.assign(new Error('Give the daily digest time as HH:MM'), { statusCode: 400 });
      if (list.some((t) => !isDigestTime(t))) throw Object.assign(new Error('Digest times are HH:MM, e.g. 15:00'), { statusCode: 400 });
      if (cleanTimes(list, 99).length > 4) throw Object.assign(new Error('A workspace can have at most 4 digest times'), { statusCode: 400 });
      defaults.options = { ...defaults.options, digestTime: list[0] };
      extras.digestTimes = cleanTimes(list.slice(1)).filter((t) => t !== list[0]).slice(0, 3);
    } else if (cur.defaults?.extras?.digestTimes) {
      extras.digestTimes = cleanTimes(cur.defaults.extras.digestTimes).slice(0, 3);
    }
    if (typeof input.onCallNotice === 'boolean') extras.onCallNotice = input.onCallNotice;
    if (typeof input.surveyResults === 'boolean') extras.surveyResults = input.surveyResults;
    if (Object.keys(extras).length) defaults.extras = extras;
    const url = input.channelWebhookUrl === undefined ? cur.channelWebhookUrl : (String(input.channelWebhookUrl || '').trim() || null);
    if (url && !/^https:\/\/[^\s]+$/i.test(url)) throw Object.assign(new Error('The channel webhook must be an https:// URL'), { statusCode: 400 });
    const data = {
      teamsEnabled: input.teamsEnabled === undefined ? cur.teamsEnabled : input.teamsEnabled === true,
      defaults,
      channelWebhookUrl: url,
      channelMinPriority: Math.min(4, Math.max(1, Number(input.channelMinPriority ?? cur.channelMinPriority) || 3)),
      updatedBy: actorEmail,
    };
    await prisma.notificationWorkspaceSetting.upsert({ where: { workspaceId: Number(workspaceId) }, update: data, create: { workspaceId: Number(workspaceId), ...data } });
    return this.workspaceSettings(workspaceId);
  }

  async _prefsFor(workspaceId, technicianId, ws = null) {
    const settings = ws || await this.workspaceSettings(workspaceId);
    const row = await prisma.notificationPreference.findUnique({ where: { workspaceId_technicianId: { workspaceId: Number(workspaceId), technicianId } } }).catch(() => null);
    return { ...effectivePrefs(settings.defaults, row), row };
  }

  async _nativeOn(workspaceId) {
    const hit = this.nativeCache.get(workspaceId);
    if (hit && hit.at > Date.now() - 300_000) return hit.on;
    const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { nativeTicketingEnabled: true } }).catch(() => null);
    const on = ws?.nativeTicketingEnabled === true;
    this.nativeCache.set(workspaceId, { on, at: Date.now() });
    return on;
  }

  // ------------------------------------------------------------ conversations

  /** The person's chat with the bot; installs the app for them first when needed. */
  async ensureConversation(email, { install = true, reconnect = false, verifyInstall = false, outcome = null } = {}) {
    const key = lc(email);
    if (!key) throw new Error('No e-mail address');
    let row = await prisma.teamsConversation.findUnique({ where: { email: key } });
    // QA 10-01 #4: a disconnected person is never re-installed behind the
    // admin's back - only an explicit Connect (reconnect) clears the mark.
    if (row?.disconnectedAt) {
      if (!reconnect) throw new TeamsDisconnectedError(key);
      row = await prisma.teamsConversation.update({ where: { email: key }, data: { disconnectedAt: null, disconnectedBy: null } });
    }
    if (row?.conversationId) {
      // An admin's Connect (14 Oct 2026): a chat on file does not prove the app
      // is still there - ask Microsoft, and put it back if the agent removed it.
      if (!verifyInstall || !install || !row.aadObjectId) return row;
      let present = true;
      try {
        present = await bot.isInstalledForUser(row.aadObjectId);
      } catch (err) {
        logger.warn(`Teams: could not check the app for ${key}: ${bot.describeError(err)}`);
      }
      if (present) {
        if (outcome) outcome.already = true;
        return row;
      }
      row = await prisma.teamsConversation.update({ where: { email: key }, data: { conversationId: null } });
      if (outcome) outcome.reinstalled = true;
    }
    let aad = row?.aadObjectId;
    try {
      if (!aad) {
        const user = await bot.findUser(key);
        if (!user?.id) throw new Error(`${key} is not in Microsoft Entra`);
        aad = user.id;
      }
      if (install) {
        const r = await bot.installForUser(aad);
        if (r === 'no_catalog_app') throw new Error('The Ticket Pulse app is not in the Teams app catalog yet — an admin uploads backend/teams-app/ticket-pulse-teams.zip');
      }
      const conv = await bot.createPersonalConversation({ aadObjectId: aad });
      return prisma.teamsConversation.upsert({
        where: { email: key },
        update: { aadObjectId: aad, conversationId: conv.conversationId, serviceUrl: conv.serviceUrl, tenantId: bot.teamsConfig().tenantId, installedAt: row?.installedAt || new Date(), lastError: null },
        create: { email: key, aadObjectId: aad, conversationId: conv.conversationId, serviceUrl: conv.serviceUrl, tenantId: bot.teamsConfig().tenantId, installedAt: new Date() },
      });
    } catch (err) {
      const msg = bot.describeError(err);
      await prisma.teamsConversation.upsert({
        where: { email: key },
        update: { aadObjectId: aad || null, lastError: msg },
        create: { email: key, aadObjectId: aad || null, lastError: msg },
      }).catch(() => {});
      throw new Error(msg);
    }
  }

  /**
   * Part C: has this person had BACKOFF_AFTER blocked sends in a row within
   * the last day? Someone with a live chat (an admin allowed the app and they
   * connected again) is never paused. Never throws.
   */
  async _backoffFor(email) {
    try {
      const key = lc(email);
      const conv = await prisma.teamsConversation.findUnique({ where: { email: key } });
      if (!conv || conv.disconnectedAt || conv.conversationId) return { active: false };
      const rows = await prisma.teamsDelivery.findMany({
        where: { email: key, status: { in: ['sent', 'failed'] } },
        orderBy: { id: 'desc' },
        take: BACKOFF_AFTER,
        select: { status: true, reason: true, createdAt: true },
      });
      return blockedBackoff(rows || []);
    } catch {
      return { active: false };
    }
  }

  /**
   * One card to one person. Returns the activity id, or null when nothing went
   * to Teams (disconnected, paused after blocked sends, or sent by e-mail).
   *
   * emailFallback (Part C): an async function that sends the same notice by
   * e-mail and returns false when it could not. Only notices with a real
   * e-mail equivalent pass one. It is used when the person is disconnected,
   * paused, or blocked by a Teams policy right now; the row is then 'emailed'
   * (reason = refKey when given, so once-only keys keep working).
   * outcome (optional object) is filled with { via: 'teams'|'email', skipped }.
   */
  async _send(email, card, { summary, workspaceId = null, technicianId = null, ticketId = null, eventKey = 'test', bell = null, refKey = null, emailFallback = null, outcome = null } = {}) {
    const base = { workspaceId, email, technicianId, ticketId, eventKey, summary };
    const viaEmail = async (why) => {
      if (typeof emailFallback !== 'function') return false;
      const ok = await Promise.resolve().then(() => emailFallback()).then((r) => r !== false).catch((err) => {
        logger.warn(`Teams: e-mail instead of a card (${eventKey}) failed for ${lc(email)}: ${err.message}`);
        return false;
      });
      if (ok) {
        await this._record({ ...base, status: 'emailed', reason: refKey ? String(refKey).slice(0, 120) : why });
        if (outcome) outcome.via = 'email';
      }
      return ok;
    };
    const skip = async (why) => {
      if (await viaEmail(why)) return null;
      await this._record({ ...base, status: 'skipped', reason: why });
      if (outcome) outcome.skipped = why;
      return null;
    };

    // A test is a person asking; it always tries.
    if (eventKey !== 'test') {
      const paused = await this._backoffFor(email);
      if (paused.active) return skip('blocked_backoff');
    }

    let conv;
    let activityId = null;
    try {
      try {
        conv = await this.ensureConversation(email);
      } catch (err) {
        if (err instanceof TeamsDisconnectedError) return skip('disconnected');
        throw err;
      }
      try {
        activityId = await bot.sendToConversation(conv, bot.cardActivity(card, { summary }));
      } catch (err) {
        // A stale conversation (app removed) — forget it once and retry through a fresh install.
        if ([403, 404].includes(err.response?.status)) {
          await prisma.teamsConversation.update({ where: { email: lc(email) }, data: { conversationId: null, lastError: bot.describeError(err) } }).catch(() => {});
          const fresh = await this.ensureConversation(email);
          activityId = await bot.sendToConversation(fresh, bot.cardActivity(card, { summary }));
        } else {
          throw err;
        }
      }
    } catch (err) {
      // Blocked by a Teams policy right now, and the notice has an e-mail
      // equivalent: the failed attempt is recorded here (it counts towards the
      // pause) and the e-mail goes instead. Anything else is the caller's.
      if (typeof emailFallback === 'function' && isBlockedByPolicy(err?.message || bot.describeError?.(err))) {
        await this._record({ ...base, status: 'failed', reason: String(err.message || 'blocked').slice(0, 120) });
        if (!(await viaEmail('blocked')) && outcome) outcome.failed = true;
        return null;
      }
      throw err;
    }
    if (outcome) outcome.via = 'teams';
    if (bell && conv.aadObjectId) {
      bot.sendActivityFeed(conv.aadObjectId, bell).catch((err) => logger.warn(`Teams bell notification failed for ${email}: ${bot.describeError(err)}`));
    }
    // refKey (5 Oct 2026): what the card is about (e.g. approval:<id>), kept in
    // `reason` on sent rows so the card can be updated when that thing changes.
    await prisma.teamsDelivery.create({ data: { workspaceId, email: lc(email), technicianId, ticketId, eventKey, status: 'sent', activityId, conversationId: conv.conversationId, ...(refKey ? { reason: String(refKey).slice(0, 120) } : {}), summary: summary ? String(summary).slice(0, 500) : null } }).catch(() => {});
    return activityId;
  }

  /**
   * A message a Mail Workflow asked for (send_teams_message, QA 10-08 #3).
   * Rules: the bot must be configured, Teams must be ON for the workspace,
   * only ACTIVE technicians of that workspace are messaged (nobody else ever
   * gets the app installed by a workflow), and one person gets one message per
   * workflow step (refKey). Personal mutes and quiet hours are for ticket
   * notifications a person tunes; an alert an admin configured is delivered.
   * @returns {{ sent, skipped, failed, firstError?, off? }}
   */
  async sendWorkflowMessage({ workspaceId, emails = [], title, body, ticketId = null, ticketRef = null, includeTicketLink = true, refKey = null, extraActions = [] } = {}) {
    const out = { sent: 0, skipped: 0, failed: 0, firstError: null, off: null };
    if (!bot.isTeamsConfigured()) { out.off = 'The Teams bot is not configured on this server'; return out; }
    const settings = await this.workspaceSettings(workspaceId);
    if (!settings.teamsEnabled) { out.off = 'Teams is switched off for this workspace (Settings → Teams)'; return out; }
    const wanted = [...new Set(emails.map((e) => lc(e)).filter(Boolean))];
    const techs = wanted.length ? await prisma.technician.findMany({
      where: { workspaceId: Number(workspaceId), isActive: true, OR: wanted.map((e) => ({ email: { equals: e, mode: 'insensitive' } })) },
      select: { id: true, email: true },
      take: 100,
    }).catch(() => []) : [];
    const techByEmail = new Map(techs.map((t) => [lc(t.email), t]));
    const heading = String(title || 'Ticket Pulse').slice(0, 150);
    const lines = textToCardMarkdown(String(body || '')).split(/\n{2,}/).map((l) => l.trim()).filter(Boolean).slice(0, 12);
    const actions = includeTicketLink && ticketId ? [{ type: 'Action.OpenUrl', title: ticketRef ? `Open ${ticketRef}` : 'Open the ticket', url: this._ticketUrl(ticketId) }] : [];
    // QA 12-21: an urgent alert to the owner carries "I'm on it" (a link, first).
    for (const a of (Array.isArray(extraActions) ? extraActions : []).slice(0, 2).reverse()) {
      if (a?.url && a?.title) actions.unshift({ type: 'Action.OpenUrl', title: String(a.title).slice(0, 40), url: String(a.url) });
    }
    const card = textCard(heading, lines.length ? lines : [String(body || '').slice(0, 1000)], actions, { icon: '🔔', word: 'Workflow' });
    const preview = String(body || '').replace(/[*_#[\]()]/g, '').replace(/\s+/g, ' ').slice(0, 150);
    for (const email of wanted) {
      const tech = techByEmail.get(email);
      const base = { workspaceId: Number(workspaceId), email, technicianId: tech?.id || null, ticketId, eventKey: 'workflow', summary: heading };
      if (!tech) { out.skipped += 1; await this._record({ ...base, status: 'skipped', reason: 'not_a_team_member' }); continue; }
      if (refKey) {
        const already = await prisma.teamsDelivery.findFirst({ where: { email, eventKey: 'workflow', status: 'sent', reason: String(refKey).slice(0, 120) }, select: { id: true } }).catch(() => null);
        if (already) { out.skipped += 1; continue; }
      }
      try {
        const activityId = await this._send(tech.email, card, {
          summary: heading, workspaceId: Number(workspaceId), technicianId: tech.id, ticketId, eventKey: 'workflow', refKey,
          bell: { title: heading, preview, ...(ticketId ? { webUrl: this._ticketUrl(ticketId) } : {}) },
        });
        if (activityId === null) out.skipped += 1; // disconnected by an admin — _send recorded it
        else out.sent += 1;
      } catch (err) {
        out.failed += 1;
        // Never an address in what goes back to the run log.
        const why = String(err.message || 'send failed').replace(/[\w.+-]+@[\w.-]+/g, 'a person').slice(0, 200);
        if (!out.firstError) out.firstError = why;
        logger.warn(`Teams workflow message to ${email} failed: ${err.message}`);
        await this._record({ ...base, status: 'failed', reason: why.slice(0, 120) });
      }
    }
    return out;
  }

  /**
   * Whether "My alerts" can deliver to this person by Teams. available = the
   * bot is configured and Teams is on for the workspace; connected = the
   * person has a chat with the bot (and was not disconnected). Never throws.
   */
  async alertReadiness(workspaceId, email) {
    try {
      if (!bot.isTeamsConfigured()) return { available: false, connected: false };
      const ws = await this.workspaceSettings(workspaceId);
      if (!ws.teamsEnabled) return { available: false, connected: false };
      const conv = email ? await prisma.teamsConversation.findUnique({ where: { email: lc(email) } }).catch(() => null) : null;
      return { available: true, connected: Boolean(conv?.conversationId) && !conv?.disconnectedAt };
    } catch (err) {
      logger.warn(`Teams alert readiness check failed (non-fatal): ${err.message}`);
      return { available: false, connected: false };
    }
  }

  /**
   * One coalesced "My alerts" batch as a Teams message (agentAlertService).
   * Only to someone who already has a chat with the bot — an alert never
   * installs the app. lines are card markdown (ticket links). Never throws.
   * @returns {{ sent: boolean, reason?: string, error?: string }}
   */
  async sendAgentAlert({ workspaceId, technician, title, lines = [], url = null } = {}) {
    try {
      const ready = await this.alertReadiness(workspaceId, technician?.email);
      if (!ready.available) return { sent: false, reason: 'teams_off' };
      if (!ready.connected) return { sent: false, reason: 'teams_not_connected' };
      const heading = String(title || 'Ticket Pulse alert').slice(0, 150);
      const actions = [{ type: 'Action.OpenUrl', title: 'Manage my alerts', url: `${baseUrl()}/mail-alerts` }];
      const card = textCard(heading, lines.length ? lines.slice(0, 13) : [heading], actions, { icon: '🔔', word: 'My alerts' });
      const activityId = await this._send(technician.email, card, {
        summary: heading, workspaceId: Number(workspaceId), technicianId: technician.id || null, eventKey: 'agent_alert',
        bell: { title: heading, preview: heading, ...(url ? { webUrl: url } : {}) },
      });
      if (activityId === null) return { sent: false, reason: 'teams_disconnected' };
      return { sent: true, via: 'teams' };
    } catch (err) {
      logger.warn(`Teams agent alert to technician ${technician?.id ?? '?'} failed (non-fatal): ${err.message}`);
      await this._record({ workspaceId: Number(workspaceId) || null, email: technician?.email, technicianId: technician?.id || null, eventKey: 'agent_alert', status: 'failed', reason: String(err.message || 'send failed').replace(/[\w.+-]+@[\w.-]+/g, 'a person').slice(0, 120), summary: title });
      return { sent: false, error: err.message };
    }
  }

  async _record(data) {
    await prisma.teamsDelivery.create({ data: { ...data, email: lc(data.email), summary: data.summary ? String(data.summary).slice(0, 500) : null } }).catch(() => {});
  }

  // ------------------------------------------------------------ events

  /** Fire-and-forget from the lifecycle service; never throws. */
  onTicketEvent(ctx) {
    if (!bot.isTeamsConfigured()) return;
    this._onTicketEvent(ctx).catch((err) => logger.warn(`Teams notification skipped for ${ctx?.event?.type} on ticket ${ctx?.ticket?.id}: ${err.message}`));
  }

  async _onTicketEvent(ctx) {
    const map = EVENT_MAP[ctx?.event?.type];
    const workspaceId = Number(ctx?.workspace?.id);
    if (!map || !workspaceId || !ctx.ticket?.id) return;
    const ws = await this.workspaceSettings(workspaceId);
    const x = ctx.event.extra || {};

    // Team channel feed: new unassigned tickets at/above the chosen priority.
    if (ctx.event.type === 'ticket.created' && ws.channelWebhookUrl && !ctx.assignedAgent && !ctx.ticket.isNoise
      && Number(ctx.ticket.priority || 0) >= ws.channelMinPriority) {
      this._ticketModelById(ctx.ticket.id, workspaceId)
        .then((model) => bot.postToWorkflowWebhook(ws.channelWebhookUrl, ticketCard({ ...(model || this._ticketModel(ctx, {})), canWrite: false, isUnassigned: false }, [{ eventKey: 'group_unassigned' }], { actionsOff: true })))
        .catch((err) => logger.warn(`Teams channel feed post failed (ws ${workspaceId}): ${bot.describeError(err)}`));
    }
    if (!ws.teamsEnabled) return;
    if (ctx.event.type === 'ticket.note_added' && x.systemNote === true) return;
    if (ctx.event.type === 'ticket.created' && (ctx.assignedAgent || ctx.ticket.isNoise)) return;

    const actor = eventActor(ctx);
    for (const [eventKey, who] of map) {
      // QA 11-19 #1: one message per survey answer - teamsExtraNotices sends it.
      if (SENT_ELSEWHERE.has(eventKey)) continue;
      const people = await this._recipients(who, ctx, workspaceId);
      for (const tech of people) {
        await this._consider(tech, eventKey, ctx, ws, actor);
      }
    }
  }

  async _recipients(kind, ctx, workspaceId) {
    const pick = async (p) => {
      if (!p?.id) return [];
      const t = await prisma.technician.findFirst({ where: { id: Number(p.id), workspaceId }, select: { id: true, name: true, email: true, timezone: true, workStartTime: true, workEndTime: true } });
      return t?.email ? [t] : [];
    };
    if (kind === 'assignee') return pick(ctx.assignedAgent);
    if (kind === 'previous') return pick(ctx.previousAgent);
    // group: members of the ticket's groups, else nobody (no guessing).
    const groupIds = await this._ticketGroupIds(ctx, workspaceId);
    if (!groupIds.length) return [];
    const members = await prisma.groupMember.findMany({ where: { groupId: { in: groupIds }, workspaceId }, select: { technicianId: true } });
    if (!members.length) return [];
    return prisma.technician.findMany({
      where: { id: { in: [...new Set(members.map((m) => m.technicianId))] }, workspaceId, isActive: true, email: { not: null } },
      select: { id: true, name: true, email: true, timezone: true, workStartTime: true, workEndTime: true },
    });
  }

  /**
   * The ticket's groups as local group ids: its FreshService group (groupId) and
   * its Ticket Pulse group (internalGroupId). QA 11-10 #1: a Ticket Pulse-born
   * ticket usually has only the second (Project Accounting's group has no
   * FreshService id), so "my groups" found nobody for every one of them.
   */
  async _ticketGroupIds(ctx, workspaceId) {
    const ids = [];
    const fsGroupId = ctx.ticket.groupId; // FreshService group id (string)
    if (fsGroupId && /^\d+$/.test(String(fsGroupId))) {
      const g = await prisma.group.findFirst({ where: { workspaceId, freshserviceId: BigInt(fsGroupId) }, select: { id: true } }).catch(() => null);
      if (g) ids.push(g.id);
    }
    let internalGroupId = ctx.ticket.internalGroupId;
    if (internalGroupId === undefined) {
      const row = await prisma.ticket.findUnique({ where: { id: Number(ctx.ticket.id) }, select: { internalGroupId: true } }).catch(() => null);
      internalGroupId = row?.internalGroupId ?? null;
    }
    if (internalGroupId) {
      const g = await prisma.group.findFirst({ where: { id: Number(internalGroupId), workspaceId }, select: { id: true } }).catch(() => null);
      if (g && !ids.includes(g.id)) ids.push(g.id);
    }
    return ids;
  }

  /** Apply the person's rules; queue for a card, hold for the digest, or skip. */
  async _consider(tech, eventKey, ctx, ws, actor) {
    const prefs = await this._prefsFor(ctx.workspace.id, tech.id, ws);
    const mode = prefs.events[eventKey];
    if (mode === 'off') return;
    const base = { workspaceId: ctx.workspace.id, email: tech.email, technicianId: tech.id, ticketId: ctx.ticket.id, eventKey };
    const summary = `${ctx.ticket.displayRef} ${ctx.ticket.subject || ''}`.trim();

    // Never about your own action.
    if ((actor.email && actor.email === lc(tech.email)) || (actor.technicianId && actor.technicianId === tech.id)) return;
    // Hand-back give-back (8 Dec 2026): the agent gets the hand-back alert
    // (Teams and e-mail) for this same assignment — not a second, generic card.
    if (eventKey === 'assigned' && Number(ctx.event?.extra?.handBackAlertTo) === Number(tech.id)) {
      await this._record({ ...base, status: 'skipped', reason: 'handback_alert', summary });
      return;
    }
    if (eventKey === 'group_unassigned' && Number(ctx.ticket.priority || 0) < Number(prefs.options.groupMinPriority || 3)) return;

    const mute = await prisma.ticketNotificationMute.findUnique({ where: { technicianId_ticketId: { technicianId: tech.id, ticketId: ctx.ticket.id } } }).catch(() => null);
    if (mute && mute.until > new Date()) { await this._record({ ...base, status: 'skipped', reason: 'muted', summary }); return; }

    if (mode === 'digest') { await this._record({ ...base, status: 'digest', summary: `${summary} — ${eventText(eventKey, ctx)}` }); return; }

    // A survey answer is never urgent, whatever the ticket's priority (QA 10-21 #2).
    const urgent = eventKey !== 'survey_response' && eventKey !== 'survey_result' && (eventKey === 'sla_breach' || Number(ctx.ticket.priority || 0) >= 4);
    if (prefs.options.respectAway && !urgent) {
      const away = await this._awayReason(tech, ctx.workspace.id);
      if (away) { await this._record({ ...base, status: 'skipped', reason: away, summary }); return; }
    }
    const quiet = await this._inQuietHours(tech);
    if (quiet && !(urgent && prefs.options.urgentBypassesQuiet)) { await this._record({ ...base, status: 'skipped', reason: 'quiet_hours', summary }); return; }

    this._queue(tech, eventKey, ctx, urgent);
  }

  async _awayReason(tech, workspaceId) {
    const tz = tech.timezone || 'America/Vancouver';
    const day = localDay(tz);
    // QA 12-21 review: every row of the day counts (a site visit plus its
    // Travel windows is three rows); the first one alone could be the visit.
    // Read soft (house rule): a read that fails or answers nothing means "not away".
    const leaves = await Promise.resolve()
      .then(() => prisma.technicianLeave.findMany({
        where: { workspaceId, technicianId: tech.id, leaveDate: new Date(`${day}T00:00:00Z`) },
      }))
      .catch(() => []);
    // Part-day windows are written in the workspace's zone.
    const away = (leaves || []).filter((l) => l && isAwayLeave(l));
    if (away.length) {
      if (away.some((l) => l.isFullDay !== false)) return 'on_leave';
      const ws = await Promise.resolve()
        .then(() => prisma.workspace?.findUnique?.({ where: { id: workspaceId }, select: { defaultTimezone: true } }))
        .catch(() => null);
      const [h, m] = localHHMM(ws?.defaultTimezone || tz).split(':').map(Number);
      const minute = h * 60 + m;
      // WFH, IGNORED and site visits (work at another site) are not on_leave.
      if (away.some((l) => Number.isFinite(l.startMinute) && Number.isFinite(l.endMinute) && minute >= l.startMinute && minute < l.endMinute)) return 'on_leave';
    }
    if (tech.workStartTime && tech.workEndTime) {
      if (['Sat', 'Sun'].includes(localWeekday(tz))) return 'off_shift';
      if (!inWindow(tech.workStartTime, tech.workEndTime, localHHMM(tz))) return 'off_shift';
    }
    return null;
  }

  async _inQuietHours(tech) {
    const pref = await prisma.technicianNotificationPreference.findUnique({ where: { technicianId: tech.id } }).catch(() => null);
    if (!pref?.quietHoursEnabled) return false;
    if (!inWindow(pref.quietHoursStart, pref.quietHoursEnd, localHHMM(tech.timezone))) return false;
    // Quiet hours never mute the person on call (QA 10-27 #2).
    return !(await isOnCallNow(tech.workspaceId ?? pref.workspaceId, tech.id));
  }

  /** Coalesce: everything for the same person + ticket within 45 s becomes one card. */
  _queue(tech, eventKey, ctx, urgent) {
    const key = `${lc(tech.email)}|${ctx.ticket.id}`;
    let entry = this.pending.get(key);
    if (!entry) {
      entry = { tech, lines: [], ctx, urgent: false, timer: null };
      this.pending.set(key, entry);
      entry.timer = setTimeout(() => this._flush(key), COALESCE_MS);
      entry.timer.unref?.();
    }
    entry.ctx = ctx; // newest state of the ticket wins
    if (!entry.lines.some((l) => l.eventKey === eventKey)) entry.lines.unshift({ eventKey, ctx, at: new Date() });
    if (urgent) {
      entry.urgent = true;
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => this._flush(key), 1_000);
      entry.timer.unref?.();
    }
  }

  async _flush(key) {
    const entry = this.pending.get(key);
    this.pending.delete(key);
    if (!entry) return;
    const { tech, ctx } = entry;
    try {
      const lines = [];
      for (const l of entry.lines) {
        const x = l.ctx.event?.extra || {};
        let text = textToCardMarkdown(eventText(l.eventKey, l.ctx));
        let who = null;
        if (l.eventKey === 'requester_replied') {
          who = l.ctx.requester?.name || null;
          if (x.entryId) {
            const e = await prisma.ticketThreadEntry.findUnique({ where: { id: Number(x.entryId) }, select: { bodyHtml: true, bodyText: true } }).catch(() => null);
            if (e) text = e.bodyHtml ? htmlToCardMarkdown(e.bodyHtml) : textToCardMarkdown(e.bodyText);
          }
        } else if (l.eventKey === 'teammate_update') {
          who = x.author || null;
        }
        lines.push({ eventKey: l.eventKey, text, who, at: l.at });
      }
      const model = await this._ticketModelById(ctx.ticket.id, ctx.workspace.id)
        || this._ticketModel(ctx, { canWrite: await this._nativeOn(ctx.workspace.id), isUnassigned: !ctx.assignedAgent });
      const card = ticketCard(model, lines);
      const first = lines[0];
      const word = EVENT_META[first.eventKey]?.heading || 'Update';
      const bell = ['sla_breach', 'sla_pre_breach'].includes(first.eventKey) || entry.urgent
        ? { title: `${word}: ${ctx.ticket.displayRef} ${ctx.ticket.subject || ''}`.slice(0, 150), preview: String(first.text || '').replace(/[*_#[\]()]/g, '').slice(0, 150), webUrl: this._ticketUrl(ctx.ticket.id) }
        : null;
      await this._send(tech.email, card, {
        summary: `${word} — ${ctx.ticket.displayRef} ${ctx.ticket.subject || ''}`,
        workspaceId: ctx.workspace.id, technicianId: tech.id, ticketId: ctx.ticket.id, eventKey: first.eventKey, bell,
      });
    } catch (err) {
      logger.warn(`Teams card to ${tech.email} for ticket ${ctx.ticket.id} failed: ${err.message}`);
      await this._record({ workspaceId: ctx.workspace.id, email: tech.email, technicianId: tech.id, ticketId: ctx.ticket.id, eventKey: entry.lines[0]?.eventKey || 'unknown', status: 'failed', reason: String(err.message).slice(0, 120) });
    }
  }

  _ticketUrl(ticketId) { return `${baseUrl()}/tickets/${ticketId}`; }

  _ticketModel(ctx, { canWrite, isUnassigned }) {
    const t = ctx.ticket;
    return {
      id: t.id,
      workspaceId: ctx.workspace.id,
      ref: t.displayRef,
      subject: t.subject,
      requesterName: ctx.requester?.name || null,
      priority: t.priority,
      priorityLabel: t.priorityLabel || PRIORITY_WORD[t.priority] || null,
      dueLabel: fmtDue(t.dueBy, ctx.workspace.timezone),
      categoryTop: t.internalCategory?.name || t.category || null,
      categorySub: t.internalSubcategory?.name || t.subCategory || null,
      descriptionMd: textToCardMarkdown(t.descriptionText),
      url: this._ticketUrl(t.id),
      canWrite: Boolean(canWrite),
      isUnassigned: Boolean(isUnassigned),
    };
  }

  /** Same model from a database row (card actions re-render from fresh data). */
  async _ticketModelById(ticketId, workspaceId) {
    const t = await prisma.ticket.findFirst({
      where: { id: Number(ticketId), workspaceId: Number(workspaceId) },
      select: {
        id: true, workspaceId: true, subject: true, priority: true, dueBy: true, freshserviceTicketId: true, nativeNumber: true, origin: true,
        assignedTechId: true, category: true, subCategory: true, description: true, descriptionText: true,
        internalCategory: { select: { name: true } }, internalSubcategory: { select: { name: true } },
        requester: { select: { name: true, jobTitle: true, entraJobTitle: true, entraOfficeLocation: true, entraCity: true } },
        workspace: { select: { defaultTimezone: true } },
      },
    });
    if (!t) return null;
    const r = t.requester || {};
    return {
      id: t.id,
      workspaceId: t.workspaceId,
      ref: ticketDisplayRef(t),
      subject: t.subject,
      url: this._ticketUrl(t.id),
      canWrite: await this._nativeOn(t.workspaceId),
      isUnassigned: !t.assignedTechId,
      categoryTop: t.internalCategory?.name || t.category || null,
      categorySub: t.internalSubcategory?.name || t.subCategory || null,
      priority: t.priority,
      priorityLabel: PRIORITY_WORD[t.priority] || null,
      dueLabel: fmtDue(t.dueBy, t.workspace?.defaultTimezone),
      overdue: Boolean(t.dueBy && t.dueBy < new Date()),
      requesterName: r.name || null,
      requesterPlace: [requesterTitle(r), r.entraOfficeLocation || r.entraCity].filter(Boolean).join(' · ') || null,
      descriptionMd: t.description ? htmlToCardMarkdown(t.description) : textToCardMarkdown(t.descriptionText),
    };
  }

  // ------------------------------------------------------------ approvals

  /** Approver card (Phase 3). Fire-and-forget from _emailApprover. */
  notifyApproval(input) {
    if (!bot.isTeamsConfigured()) return;
    this._notifyApproval(input).catch((err) => logger.warn(`Teams approval card to ${input?.approval?.approverEmail} skipped: ${err.message}`));
  }

  async _notifyApproval({ approval, ticket, decisionUrl, categoryName, requestedByName, note, noteImages = [], owner = null }) {
    const ws = await this.workspaceSettings(ticket.workspaceId);
    if (!ws.teamsEnabled) return;
    const email = lc(approval.approverEmail);
    const tech = await prisma.technician.findFirst({ where: { workspaceId: ticket.workspaceId, email: { equals: email, mode: 'insensitive' } }, select: { id: true } });
    if (tech) {
      const prefs = await this._prefsFor(ticket.workspaceId, tech.id, ws);
      if (prefs.events.approval_waiting === 'off') return;
    }
    const a = {
      approvalId: approval.id, ticketId: ticket.id, workspaceId: ticket.workspaceId, categoryName,
      ref: ticketDisplayRef(ticket), subject: ticket.subject, requesterName: owner?.name || ticket.requester?.name || null, throughName: owner?.through || null,
      askedByName: requestedByName, decisionUrl,
      // 19 Oct 2026: pasted pictures show as pictures, not as "[Image: name]".
      noteMd: textToCardMarkdown(noteImages.length ? noteTextWithoutMarkers(note) : note), noteImages,
      tierLabel: approval.tier && approval.tier > 1 ? `Tier ${approval.tier}` : null,
    };
    await this._send(email, approvalCard(a), {
      summary: `Approval waiting: ${categoryName || ticket.subject || ''}`,
      workspaceId: ticket.workspaceId, technicianId: tech?.id || null, ticketId: ticket.id, eventKey: 'approval_waiting', refKey: `approval:${approval.id}`,
      bell: { title: `Approval waiting: ${categoryName || ticket.subject || ''}`.slice(0, 150), preview: noteTextForPreview(note) || ticket.subject, webUrl: decisionUrl },
    });
  }

  /**
   * QA 12-01 — an approval question reached only the asked person's inbox
   * (one e-mail at 6:59 PM, then nothing). Now each person in To who is an
   * active technician of the workspace also gets a short Teams card: who
   * asked, the question's first lines, and a link to the ticket's Approvals
   * tab. The reminder sweep sends the same card with "Reminder" on it.
   *
   * Their own choices hold, as for ticket notices: the 'approval_question'
   * row (Teams | Off), a per-ticket mute, away / off shift and quiet hours.
   * Never the author. Never throws.
   *
   * input: { workspaceId, ticket: { id, subject, origin, nativeNumber, freshserviceTicketId },
   *          messageId, recipients: [{ email, name }], askedByName, askedByEmail,
   *          excerpt, categoryName, reminder (0 = the question itself; n = reminder n) }
   * @returns {Promise<Array<{ email, status: 'sent'|'skipped'|'off'|'not_a_team_member'|'teams_off'|'failed', reason? }>>}
   */
  async notifyApprovalQuestion({ workspaceId, ticket, messageId, recipients = [], askedByName = null, askedByEmail = null, excerpt = '', categoryName = null, reminder = 0 } = {}) {
    const out = [];
    try {
      const people = (Array.isArray(recipients) ? recipients : []).filter((p) => p?.email && lc(p.email) !== lc(askedByEmail));
      if (!people.length || !ticket?.id) return out;
      if (!bot.isTeamsConfigured()) return people.map((p) => ({ email: lc(p.email), status: 'teams_off' }));
      const ws = await this.workspaceSettings(workspaceId);
      if (!ws.teamsEnabled) return people.map((p) => ({ email: lc(p.email), status: 'teams_off' }));
      const ref = ticketDisplayRef(ticket);
      const url = `${this._ticketUrl(ticket.id)}?tab=approvals`;
      const asker = askedByName || 'Someone';
      const heading = `${reminder ? 'Reminder: ' : ''}${asker} asked you a question`.slice(0, 150);
      const lines = [
        `**${ref}** ${textToCardMarkdown(ticket.subject || '')}`.trim(),
        `> ${textToCardMarkdown(excerpt || '')}`,
        reminder
          ? `Still waiting for your answer${categoryName ? ` on the ${textToCardMarkdown(categoryName)} approval` : ''}. Answer in Ticket Pulse, or reply to the e-mail.`
          : `${categoryName ? `About the ${textToCardMarkdown(categoryName)} approval. ` : ''}Answer in Ticket Pulse, or reply to the e-mail.`,
      ];
      const card = textCard(heading, lines, [{ type: 'Action.OpenUrl', title: 'Open the approval', url }], { icon: '❓', word: 'Approval' });
      for (const p of people) {
        const email = lc(p.email);
        const tech = await prisma.technician.findFirst({
          where: { workspaceId: Number(workspaceId), isActive: true, email: { equals: email, mode: 'insensitive' } },
          select: { id: true, name: true, email: true, timezone: true, workStartTime: true, workEndTime: true },
        }).catch(() => null);
        if (!tech) { out.push({ email, status: 'not_a_team_member' }); continue; }
        const base = { workspaceId: Number(workspaceId), email, technicianId: tech.id, ticketId: ticket.id, eventKey: 'approval_question', summary: `${heading} — ${ref}` };
        const prefs = await this._prefsFor(workspaceId, tech.id, ws);
        if (prefs.events.approval_question === 'off') { out.push({ email, status: 'off' }); continue; }
        const mute = await prisma.ticketNotificationMute.findUnique({ where: { technicianId_ticketId: { technicianId: tech.id, ticketId: ticket.id } } }).catch(() => null);
        if (mute && mute.until > new Date()) { await this._record({ ...base, status: 'skipped', reason: 'muted' }); out.push({ email, status: 'skipped', reason: 'muted' }); continue; }
        if (prefs.options.respectAway) {
          const away = await this._awayReason(tech, Number(workspaceId));
          if (away) { await this._record({ ...base, status: 'skipped', reason: away }); out.push({ email, status: 'skipped', reason: away }); continue; }
        }
        if (await this._inQuietHours(tech)) { await this._record({ ...base, status: 'skipped', reason: 'quiet_hours' }); out.push({ email, status: 'skipped', reason: 'quiet_hours' }); continue; }
        try {
          const activityId = await this._send(tech.email, card, {
            ...base, refKey: `approval-question:${messageId}:${reminder || 0}`,
            bell: { title: heading, preview: String(excerpt || '').slice(0, 150), webUrl: url },
          });
          out.push(activityId === null ? { email, status: 'skipped', reason: 'disconnected' } : { email, status: 'sent' });
        } catch (err) {
          logger.warn(`Teams approval question card to ${email} failed: ${err.message}`);
          await this._record({ ...base, status: 'failed', reason: String(err.message || 'send failed').slice(0, 120) });
          out.push({ email, status: 'failed' });
        }
      }
    } catch (err) {
      logger.warn(`Teams approval question notice skipped (non-fatal): ${err.message}`);
    }
    return out;
  }

  async _approvalModel(approvalId, ticketId, workspaceId, decisionUrl = null) {
    const ap = await prisma.ticketApproval.findFirst({ where: { id: Number(approvalId), ticketId: Number(ticketId), workspaceId: Number(workspaceId) } });
    if (!ap) return null;
    const t = await prisma.ticket.findFirst({ where: { id: ap.ticketId }, select: { id: true, subject: true, freshserviceTicketId: true, nativeNumber: true, origin: true, requester: { select: { name: true, email: true } } } });
    const owner = await requestedFor(ap, t?.requester);
    const cat = ap.approvalCategoryId ? await prisma.approvalCategory.findUnique({ where: { id: ap.approvalCategoryId }, select: { name: true } }).catch(() => null) : null;
    const last = await prisma.teamsDelivery.findFirst({ where: { ticketId: ap.ticketId, eventKey: 'approval_waiting', email: lc(ap.approverEmail) }, orderBy: { id: 'desc' }, select: { id: true } });
    // The card's own link carries the token the pictures are served under.
    const ownLink = isOwnAppUrl(decisionUrl);
    const token = ownLink ? tokenFromDecisionUrl(decisionUrl) : null;
    const noteImages = token
      ? (await findNoteImages(ap)).map((img) => ({ name: img.fileName, url: noteImagePath(token, img.id, { absolute: true }) })).filter((x) => x.url)
      : [];
    return {
      approval: ap,
      model: {
        approvalId: ap.id, ticketId: ap.ticketId, workspaceId: ap.workspaceId, categoryName: cat?.name || null,
        ref: t ? ticketDisplayRef(t) : null, subject: t?.subject || null, requesterName: owner?.name || t?.requester?.name || null, throughName: owner?.through || null,
        askedByName: null, noteMd: textToCardMarkdown(noteImages.length ? noteTextWithoutMarkers(ap.requestNote) : ap.requestNote), noteImages,
        tierLabel: ap.tier && ap.tier > 1 ? `Tier ${ap.tier}` : null,
        // The approver's own link rides in the card data (the token is stored hashed).
        decisionUrl: ownLink ? decisionUrl : `${baseUrl()}/approvals`,
        lastDeliveryId: last?.id || null,
      },
    };
  }

  /**
   * Approval cards follow the approval (5 Oct 2026). When an approval on this
   * ticket is decided, cancelled, superseded, handed on or withdrawn anywhere
   * (Ticket Pulse, the e-mail link, another approver), every approval card
   * already sent for it is rewritten in place so nobody acts on a stale card.
   * Cards still waiting (pending / question asked) are left alone.
   * Fire-and-forget; never throws.
   */
  refreshApprovalCards(ticketId) {
    if (!bot.isTeamsConfigured() || !Number(ticketId)) return Promise.resolve(0);
    // The promise (never rejects) is for callers that must wait — the approval sweep script.
    return this._refreshApprovalCards(Number(ticketId)).catch((err) => { logger.warn(`Teams approval cards for ticket ${ticketId} not refreshed: ${err.message}`); return 0; });
  }

  async _refreshApprovalCards(ticketId) {
    const rows = await prisma.teamsDelivery.findMany({
      where: { ticketId, eventKey: 'approval_waiting', status: 'sent', activityId: { not: null }, createdAt: { gte: new Date(Date.now() - 45 * 86400_000) } },
      orderBy: { id: 'asc' },
      take: 25,
    });
    if (!rows.length) return 0;
    const approvals = await prisma.ticketApproval.findMany({ where: { ticketId }, orderBy: { id: 'asc' } });
    let updated = 0;
    for (const row of rows) {
      const ref = /^approval:(\d+)$/.exec(String(row.reason || ''));
      let ap = null;
      if (ref) {
        ap = approvals.find((a) => a.id === Number(ref[1])) || null;
      } else {
        // Cards sent before refKey existed: the latest approval addressed to
        // this person that existed when the card went out.
        const sentAt = new Date(row.createdAt).getTime() + 60_000;
        ap = approvals.filter((a) => lc(a.approverEmail) === lc(row.email) && new Date(a.createdAt).getTime() <= sentAt).pop() || null;
        if (!ap) continue;
      }
      let card;
      if (!ap) {
        card = textCard('This approval request was withdrawn', ['Nothing is needed from you.']);
      } else {
        const stage = approvalClosedStage(ap, row.email);
        if (!stage) continue;
        const found = await this._approvalModel(ap.id, ap.ticketId, ap.workspaceId);
        if (!found) continue;
        card = approvalCard(found.model, stage);
      }
      const conv = await prisma.teamsConversation.findUnique({ where: { email: lc(row.email) } }).catch(() => null);
      if (!conv?.serviceUrl || !row.conversationId) continue;
      try {
        await bot.updateActivity({ serviceUrl: conv.serviceUrl, conversationId: row.conversationId, activityId: row.activityId }, bot.cardActivity(card, { summary: 'Approval updated' }));
        updated++;
      } catch (err) {
        logger.warn(`Teams approval card ${row.id} (${row.email}) not updated: ${bot.describeError(err)}`);
      }
    }
    if (updated) logger.info(`Teams: ${updated} approval card(s) on ticket ${ticketId} updated`);
    return updated;
  }

  // ------------------------------------------------------------ bot endpoint

  /**
   * Handle one inbound Bot Framework activity. Returns the HTTP body for an
   * invoke (card actions), or null for everything else.
   */
  async handleActivity(activity) {
    const type = activity?.type;
    if (type === 'conversationUpdate' || type === 'installationUpdate') {
      await this._rememberConversation(activity);
      return null;
    }
    if (type === 'message') {
      await this._onMessage(activity);
      return null;
    }
    if (type === 'invoke' && activity.name === 'adaptiveCard/action') {
      return this._onAction(activity);
    }
    return null;
  }

  async _emailForActivity(activity) {
    const aad = activity?.from?.aadObjectId;
    if (!aad) return null;
    const row = await prisma.teamsConversation.findFirst({ where: { aadObjectId: aad } });
    if (row?.email) return row.email;
    const user = await bot.findUser(aad).catch(() => null);
    return lc(user?.mail || user?.userPrincipalName) || null;
  }

  async _rememberConversation(activity) {
    if (activity.conversation?.conversationType && activity.conversation.conversationType !== 'personal') return;
    if (activity.type === 'installationUpdate' && activity.action && !String(activity.action).startsWith('add')) return;
    const aad = activity.from?.aadObjectId;
    if (!aad || !activity.conversation?.id) return;
    const email = await this._emailForActivity(activity);
    if (!email) return;
    const prev = await prisma.teamsConversation.findUnique({ where: { email } });
    await prisma.teamsConversation.upsert({
      where: { email },
      // The person adding the app back themselves (installationUpdate add) is
      // their own reconnect; any other update keeps an admin's disconnect.
      update: { aadObjectId: aad, conversationId: activity.conversation.id, serviceUrl: activity.serviceUrl, tenantId: activity.conversation.tenantId || activity.channelData?.tenant?.id || null, installedAt: prev?.installedAt || new Date(), lastError: null, ...(activity.type === 'installationUpdate' ? { disconnectedAt: null, disconnectedBy: null } : {}) },
      create: { email, aadObjectId: aad, conversationId: activity.conversation.id, serviceUrl: activity.serviceUrl, tenantId: activity.conversation.tenantId || activity.channelData?.tenant?.id || null, installedAt: new Date() },
    });
    const stillDisconnected = prev?.disconnectedAt && activity.type !== 'installationUpdate';
    if (prev?.conversationId !== activity.conversation.id && !stillDisconnected) {
      await bot.sendToConversation({ serviceUrl: activity.serviceUrl, conversationId: activity.conversation.id }, bot.cardActivity(this._helpCard(), { summary: 'Ticket Pulse is connected' })).catch(() => {});
    }
  }

  _helpCard() {
    return textCard('Ticket Pulse is connected', [
      'You will get a message here when a ticket is assigned to you, the requester replies, an SLA is close to breaching, an approval waits for you, and more.',
      'Take a ticket, add a note, reply or snooze straight from the card. Type **my tickets** for your open tickets.',
      'New: paste a screenshot or a chat here and Ticket Pulse fills in a ticket for you to create in one click.',
    ], [{ type: 'Action.OpenUrl', title: 'Choose what you are told about', url: `${baseUrl()}/mail-alerts` }]);
  }

  async _onMessage(activity) {
    const text = lc(String(activity.text || '').replace(/<[^>]+>/g, ''));
    const email = await this._emailForActivity(activity);
    // QA 10-01 #3: a screenshot or a pasted chat (not a command) → Autofill.
    // It answers with its own card and fills it in the background.
    const intake = await import('./teamsIntakeService.js');
    // Teams assistant (plans/TEAMS_BOT_COMMANDS_PLAN.md): a question to the bot
    // is answered, not offered as a ticket. 'legacy' (assistant switched off by
    // the person, or not a personal chat) keeps the bot exactly as it was.
    const { default: assistant } = await import('./teamsAssistantService.js');
    const route = await assistant.route(activity, email).catch(() => 'legacy');
    if (route === 'assistant' || route === 'unsure') {
      assistant.handleMessage(activity, email, { route }).catch((err) => logger.warn(`Teams assistant failed: ${err.message}`));
      return;
    }
    if (route === 'autofill' || (route === 'legacy' && intake.wantsAutofill(activity))) {
      intake.default.handleMessage(activity, email).catch((err) => logger.warn(`Teams Autofill failed: ${err.message}`));
      return;
    }
    let card;
    if (text.includes('my tickets') && email) {
      card = await this._digestCardFor(email).catch(() => null);
      if (!card) card = textCard('No open tickets found for you', [`Signed in as ${email}.`]);
    } else if (text.includes('setting')) {
      card = textCard('Your Teams notifications', ['Choose what Ticket Pulse tells you about, quiet hours and the daily digest.'], [{ type: 'Action.OpenUrl', title: 'Open My Alerts', url: `${baseUrl()}/mail-alerts` }]);
    } else {
      card = this._helpCard();
    }
    await bot.replyToActivity(activity, bot.cardActivity(card)).catch((err) => logger.warn(`Teams reply failed: ${bot.describeError(err)}`));
  }

  async _onAction(activity) {
    const action = activity.value?.action || {};
    const verb = String(action.verb || '');
    const data = action.data || {};
    const toast = (msg) => ({ statusCode: 200, type: 'application/vnd.microsoft.activity.message', value: msg });
    const cardRes = (card) => ({ statusCode: 200, type: 'application/vnd.microsoft.card.adaptive', value: card });
    const email = await this._emailForActivity(activity);
    if (!email) return toast('Ticket Pulse could not tell who you are.');
    const workspaceId = Number(data.workspaceId);
    const ticketId = Number(data.ticketId);

    try {
      if (verb.startsWith('approval.')) return cardRes(await this._approvalAction(verb, data, email));
      if (verb.startsWith('autofill.')) {
        const { default: teamsIntakeService } = await import('./teamsIntakeService.js');
        return cardRes(await teamsIntakeService.handleAction(verb, data, email, activity));
      }
      if (verb.startsWith('assist.')) {
        const { default: assistant } = await import('./teamsAssistantService.js');
        const out = await assistant.handleAction(verb, data, email, activity);
        return out.card ? cardRes(out.card) : toast(out.toast);
      }

      const tech = await prisma.technician.findFirst({ where: { workspaceId, email: { equals: email, mode: 'insensitive' } }, select: { id: true, name: true, email: true } });
      if (!tech) return toast('You are not an agent in this workspace.');
      const actor = { email: lc(tech.email), name: tech.name, role: 'agent', workspaceRole: null, technicianId: tech.id, kind: 'agent', via: 'teams' };
      const model = await this._ticketModelById(ticketId, workspaceId);
      if (!model) return toast('That ticket no longer exists.');
      const { default: ticketService } = await import('./ticketService.js');

      if (verb === 'take') {
        if (!model.isUnassigned) return cardRes(ticketCard({ ...model, isUnassigned: false }, [], { outcome: OUTCOMES.already }));
        await ticketService.assignTicket(ticketId, workspaceId, tech.id, actor);
        return cardRes(ticketCard({ ...model, isUnassigned: false }, [], { outcome: OUTCOMES.taken }));
      }
      if (verb === 'note' || verb === 'reply') {
        const body = String(data[verb === 'note' ? 'noteText' : 'replyText'] || '').trim();
        if (!body) return toast('Write something first.');
        if (!model.canWrite) return toast('Notes and replies from Teams need native ticketing in this workspace — open the ticket instead.');
        const input = { bodyText: body, bodyHtml: `<p>${body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')}</p>` };
        if (verb === 'note') await ticketService.addPrivateNote(ticketId, workspaceId, input, actor);
        else await ticketService.addReply(ticketId, workspaceId, input, actor);
        return cardRes(ticketCard(model, [], { outcome: { ...OUTCOMES[verb], detail: body.length > 160 ? `${body.slice(0, 159)}…` : body } }));
      }
      if (verb === 'snooze' || verb === 'mute') {
        const until = verb === 'snooze' ? new Date(Date.now() + SNOOZE_MS) : MUTE_FOREVER;
        await prisma.ticketNotificationMute.upsert({ where: { technicianId_ticketId: { technicianId: tech.id, ticketId } }, update: { until }, create: { technicianId: tech.id, ticketId, until } });
        return cardRes(ticketCard(model, [], { outcome: OUTCOMES[verb] }));
      }
      return toast('Unknown action.');
    } catch (err) {
      logger.warn(`Teams card action ${verb} by ${email} failed: ${err.message}`);
      return toast(`That did not work: ${String(err.message).slice(0, 200)}`);
    }
  }

  async _approvalAction(verb, data, email) {
    const found = await this._approvalModel(data.approvalId, data.ticketId, data.workspaceId, data.decisionUrl);
    if (!found) return textCard('This approval no longer exists');
    const { approval, model } = found;
    if (lc(approval.approverEmail) !== lc(email)) return approvalCard(model, 'ask', { error: 'Only the named approver can decide this approval.' });
    if (closedByTicketClose(approval)) return approvalCard(model, approvalClosedStage(approval, email));
    if (approval.status !== 'pending' && approval.status !== 'info_requested') {
      return approvalCard(model, { done: approval.status === 'approved' ? 'approved' : approval.status === 'rejected' ? 'rejected' : 'closed', detail: `This approval is ${approval.status}.` });
    }
    if (verb === 'approval.back') return approvalCard(model, 'ask');
    const decision = data.decision === 'rejected' ? 'rejected' : 'approved';
    if (verb === 'approval.prepare') return approvalCard(model, { confirm: decision });
    if (verb === 'approval.confirm') {
      const note = String(data.decisionNote || '').trim() || null;
      if (decision === 'rejected' && !note) return approvalCard(model, { confirm: decision }, { error: 'Add a reason for not approving.' });
      const person = await bot.findUser(email).catch(() => null);
      const actor = { email: lc(email), name: person?.displayName || email };
      const { default: ticketApprovalService } = await import('./ticketApprovalService.js');
      try {
        await ticketApprovalService.decideInApp(approval.ticketId, approval.workspaceId, approval.id, decision, note, actor);
      } catch (err) {
        // 20 Nov 2026: the ticket closed while the card was open — nothing was recorded.
        if (err?.code === 'approval_closed_by_ticket') {
          return approvalCard(model, { done: 'closed', word: 'Closed', headline: 'No longer needed', detail: 'The ticket was closed without a decision, so your answer was not recorded. Nothing is needed from you.' });
        }
        throw err;
      }
      return approvalCard(model, { done: decision, detail: note ? `Your note: ${note}` : 'Recorded on the ticket; the agent is told.' });
    }
    return approvalCard(model, 'ask');
  }

  // ------------------------------------------------------------ digest

  start() {
    if (this.digestTimer || !bot.isTeamsConfigured()) return;
    this.digestTimer = setInterval(() => {
      this.runDigests().catch((err) => logger.warn(`Teams digest run failed: ${err.message}`));
      // QA 11-17 #3: the on-call start notice rides the same 10-minute tick.
      import('./teamsExtraNotices.js')
        .then(({ default: extras }) => extras.runOnCallNotices())
        .catch((err) => logger.warn(`Teams on-call notices failed: ${err.message}`));
    }, 10 * 60 * 1000);
    this.digestTimer.unref?.();
  }

  /** True inside the running app (start() was called); scripts never start it. */
  isRunning() {
    return Boolean(this.digestTimer);
  }

  /**
   * Digests. QA 11-17 #2: up to four times a day. The person's own daily
   * digest time (their zone) as before, plus the extra workspace times
   * (Pacific) they switched on. One digest per time per day: a time is due
   * when it has passed and last_digest_at is older than it (durable across
   * restarts). A later digest the same day lists only what is new since the
   * earlier one; with nothing new it is not sent.
   */
  async runDigests(now = new Date()) {
    const rows = await prisma.notificationPreference.findMany({});
    for (const row of rows) {
      const ws = await this.workspaceSettings(row.workspaceId);
      if (!ws.teamsEnabled) continue;
      const prefs = effectivePrefs(ws.defaults, row);
      const wantsDigest = prefs.options.dailyDigest || offeredEvents(ws).some((e) => prefs.events[e.key] === 'digest');
      if (!wantsDigest) continue;
      const tech = await prisma.technician.findUnique({ where: { id: row.technicianId }, select: { id: true, name: true, email: true, timezone: true } });
      if (!tech?.email) continue;
      const tz = tech.timezone || 'America/Vancouver';
      // Weekends are judged per slot, in the slot's own zone (digestSlotsFor).
      const slots = digestSlotsFor({ now, firstTime: prefs.options.digestTime || '08:00', firstTz: tz, extras: optedExtraTimes(ws.digestTimes, prefs.options.digestSlots) });
      const plan = planDigest({ slots, lastDigestAt: row.lastDigestAt, now });
      // already_today: the daily digest went out today before the person moved their time.
      if (!plan || plan.skip) continue;
      const { due, sinceLabel } = plan;
      const base = { workspaceId: row.workspaceId, email: tech.email, technicianId: tech.id, eventKey: 'digest' };
      try {
        const card = await this._digestCardFor(tech.email, { workspaceId: row.workspaceId, since: row.lastDigestAt, sinceLabel });
        if (card) await this._send(tech.email, card, { summary: sinceLabel || 'Your tickets today', workspaceId: row.workspaceId, technicianId: tech.id, eventKey: 'digest' });
        else if (sinceLabel) await this._record({ ...base, status: 'skipped', reason: 'nothing_new', summary: `${due.label} digest` });
      } catch (err) {
        logger.warn(`Teams digest for ${tech.email} failed: ${err.message}`);
      }
      await prisma.notificationPreference.update({ where: { id: row.id }, data: { lastDigestAt: now } }).catch(() => {});
    }
  }

  /**
   * The digest card. sinceLabel (a later digest the same day): only what is
   * new since `since` - the notices held for the digest and the tickets
   * assigned to the person since then; null when there is nothing new.
   */
  async _digestCardFor(email, { workspaceId = null, since = null, sinceLabel = null } = {}) {
    const techs = await prisma.technician.findMany({ where: { email: { equals: lc(email), mode: 'insensitive' }, ...(workspaceId ? { workspaceId } : {}) }, select: { id: true, name: true, workspaceId: true, timezone: true } });
    if (!techs.length) return null;
    if (sinceLabel && since) return this._sinceDigestCard(email, techs, { since, sinceLabel });
    // Open = an Open- or Pending-base status, noise left out, real counts (7 Oct
    // 2026); the rule lives in myOpenTickets.js, shared with the Teams assistant.
    const now = new Date();
    const tz = techs[0].timezone || 'America/Vancouver';
    const today = localDay(tz, now);
    const { rows: open, counts: mine } = await myOpenTickets(techs, { take: DIGEST_ROWS, now, tz });
    const [openCount, overdueCount, dueTodayCount] = [mine.open, mine.overdue, mine.dueToday];
    const rows = open.map((t) => ({
      ref: ticketDisplayRef(t), subject: t.subject, url: this._ticketUrl(t.id), priority: t.priority,
      overdue: Boolean(t.dueBy && t.dueBy < now), dueLabel: t.dueBy ? fmtDue(t.dueBy, tz) : '',
      dueToday: Boolean(t.dueBy && localDay(tz, t.dueBy) === today),
    }));
    const held = await prisma.teamsDelivery.findMany({
      where: { email: lc(email), status: 'digest', ...(since ? { createdAt: { gt: since } } : { createdAt: { gt: new Date(Date.now() - 24 * 3600 * 1000) } }) },
      orderBy: { id: 'desc' }, take: 8, select: { eventKey: true, summary: true },
    });
    return digestCard({
      name: techs[0].name,
      counts: { open: openCount, overdue: overdueCount, dueToday: dueTodayCount, waiting: 0 },
      rows,
      held,
      queueUrl: `${baseUrl()}/tickets?view=mine`,
    });
  }

  /** QA 11-17 #2: a later digest the same day - what is new since the earlier one. */
  async _sinceDigestCard(email, techs, { since, sinceLabel }) {
    const now = new Date();
    const tz = techs[0].timezone || 'America/Vancouver';
    const held = await Promise.resolve().then(() => prisma.teamsDelivery.findMany({
      where: { email: lc(email), status: 'digest', createdAt: { gt: since } },
      orderBy: { id: 'desc' }, take: 50, select: { eventKey: true, summary: true },
    })).catch(() => []) || [];
    const scopes = await openTicketScopes(techs);
    const where = { AND: [{ OR: scopes }, { OR: [{ assignedAt: { gt: since } }, { createdAt: { gt: since } }] }], isNoise: false };
    const [fresh, freshCount] = await Promise.all([
      Promise.resolve().then(() => prisma.ticket.findMany({
        where,
        select: { id: true, workspaceId: true, subject: true, dueBy: true, priority: true, status: true, freshserviceTicketId: true, nativeNumber: true, origin: true },
        orderBy: [{ dueBy: { sort: 'asc', nulls: 'last' } }, { id: 'desc' }],
        take: DIGEST_ROWS,
      })).catch(() => []),
      Promise.resolve().then(() => prisma.ticket.count({ where })).catch(() => 0),
    ]);
    const newCount = Math.max(Number(freshCount) || 0, (fresh || []).length);
    if (!newCount && !held.length) return null;
    const mine = await myOpenTickets(techs, { take: 0, now, tz }).catch(() => null);
    const today = localDay(tz, now);
    return digestCard({
      name: techs[0].name,
      counts: { open: mine?.counts?.open ?? 0, overdue: mine?.counts?.overdue ?? 0, dueToday: mine?.counts?.dueToday ?? 0, waiting: 0 },
      rows: (fresh || []).map((t) => ({
        ref: ticketDisplayRef(t), subject: t.subject, url: this._ticketUrl(t.id), priority: t.priority,
        overdue: Boolean(t.dueBy && t.dueBy < now), dueLabel: t.dueBy ? fmtDue(t.dueBy, tz) : '',
        dueToday: Boolean(t.dueBy && localDay(tz, t.dueBy) === today),
      })),
      held,
      queueUrl: `${baseUrl()}/tickets?view=mine`,
      since: { label: sinceLabel, summary: sinceSummary({ held, newCount }), total: newCount },
    });
  }

  /**
   * One { workspace, my technician ids there, open-like status names } scope
   * per workspace the person is an agent in. Status names come from the
   * workspace's registry (custom open/pending statuses count); a registry
   * that cannot be read falls back to Open / Pending.
   */
  async _openTicketScopes(techs) {
    return openTicketScopes(techs);
  }

  // ------------------------------------------------------------ agent API

  async _tech(email, workspaceId) {
    const { resolveAgentTechnician } = await import('./agentCompetencyService.js');
    try {
      const { technician } = await resolveAgentTechnician(email, workspaceId);
      return technician;
    } catch (err) {
      // QA 11-10 #1: not an active agent in the workspace on screen. Show (and save)
      // the person's own agent workspace, and say so, rather than refusing.
      if (!workspaceId) throw err;
      const { technician } = await resolveAgentTechnician(email, null);
      return { ...technician, requestedWorkspaceId: Number(workspaceId) };
    }
  }

  async myStatus(email, workspaceId) {
    const tech = await this._tech(email, workspaceId);
    const ws = await this.workspaceSettings(tech.workspaceId);
    // QA 11-10 #1: say which workspace these settings belong to, and whether the
    // person is an agent there (an inactive row never gets group notices).
    const wsRow = await prisma.workspace.findUnique({ where: { id: tech.workspaceId }, select: { name: true } }).catch(() => null);
    const askedRow = tech.requestedWorkspaceId && tech.requestedWorkspaceId !== tech.workspaceId
      ? await prisma.workspace.findUnique({ where: { id: tech.requestedWorkspaceId }, select: { id: true, name: true } }).catch(() => null)
      : null;
    const { events, options } = await this._prefsFor(tech.workspaceId, tech.id, ws);
    const conv = await prisma.teamsConversation.findUnique({ where: { email: lc(tech.email) } }).catch(() => null);
    const mutes = await prisma.ticketNotificationMute.findMany({ where: { technicianId: tech.id, until: { gt: new Date() } }, orderBy: { createdAt: 'desc' }, take: 50 });
    const tickets = mutes.length ? await prisma.ticket.findMany({ where: { id: { in: mutes.map((m) => m.ticketId) } }, select: { id: true, subject: true, freshserviceTicketId: true, nativeNumber: true, origin: true } }) : [];
    const byId = new Map(tickets.map((t) => [t.id, t]));
    const recent = await prisma.teamsDelivery.findMany({ where: { email: lc(tech.email) }, orderBy: { id: 'desc' }, take: 8, select: { eventKey: true, status: true, reason: true, summary: true, createdAt: true } });
    // Part C: the same status the admin sees (connected / disconnected /
    // blocked by a Teams policy), from the last week of deliveries.
    const week = await Promise.resolve().then(() => prisma.teamsDelivery.findMany({
      where: { email: lc(tech.email), createdAt: { gte: new Date(Date.now() - WEEK_MS) } },
      orderBy: { id: 'desc' },
      take: 500,
      select: { status: true, reason: true, createdAt: true },
    })).catch(() => []);
    const health = deriveTeamsStatus({ conv, rows: week || [] });
    const wsDefaultEvents = effectivePrefs(ws.defaults, null).events;
    // QA 11-17 #4 / 11-19 #1: admins may choose everyone's survey results.
    const surveyScopeChoice = ws.surveyResults ? await this._canSeeAllSurveys(tech.email, tech.workspaceId) : false;
    return {
      workspace: { id: tech.workspaceId, name: wsRow?.name || null },
      notAgentIn: askedRow ? { id: askedRow.id, name: askedRow.name } : null,
      configured: bot.isTeamsConfigured(),
      enabled: ws.teamsEnabled,
      connection: {
        connected: Boolean(conv?.conversationId) && !conv?.disconnectedAt, disconnected: Boolean(conv?.disconnectedAt), installedAt: conv?.installedAt || null, lastError: conv?.lastError || null,
        status: health.state, lastBlockedAt: health.lastBlockedAt, missed7d: health.missed7d, emailedInstead7d: health.emailedInstead7d, backoffUntil: health.backoffUntil,
        disconnectedAt: health.disconnectedAt, disconnectedByAdmin: Boolean(conv?.disconnectedAt) && lc(conv?.disconnectedBy) !== lc(tech.email),
      },
      events: offeredEvents(ws).map((e) => ({
        key: e.key, label: e.label, group: e.group, mode: events[e.key], workspaceDefault: wsDefaultEvents[e.key], ...(e.modes ? { modes: e.modes } : {}),
      })),
      // The stored scope as it is (the panel shows the choice only with
      // surveyScopeChoice, and Mine without it; sending a forced 'mine' back
      // would overwrite 'all').
      options,
      // QA 11-17 #2: every digest time of the workspace; the first is the daily digest.
      digestTimes: ws.digestTimes,
      surveyScopeChoice,
      mutes: mutes.map((m) => ({ ticketId: m.ticketId, until: m.until, forever: m.until >= MUTE_FOREVER, ref: byId.get(m.ticketId) ? ticketDisplayRef(byId.get(m.ticketId)) : `#${m.ticketId}`, subject: byId.get(m.ticketId)?.subject || null })),
      recent,
    };
  }

  async saveMyPrefs(email, workspaceId, input = {}) {
    const tech = await this._tech(email, workspaceId);
    const clean = cleanPrefs(input, { personal: true });
    // QA 11-17 fix: a save MERGES. The panel only sends the rows it shows
    // (rows behind a workspace switch that is off are hidden), so a stored
    // choice for a key not in the request is kept, never wiped.
    const row = await prisma.notificationPreference.findUnique({ where: { workspaceId_technicianId: { workspaceId: tech.workspaceId, technicianId: tech.id } } }).catch(() => null);
    const stored = cleanPrefs({ events: row?.events || {}, options: row?.options || {} }, { personal: true });
    const events = { ...stored.events, ...clean.events };
    const options = { ...stored.options, ...clean.options };
    // The survey scope changes only when the person can choose it right now
    // ("everyone's" allowed here, and they are an admin). Any
    // other save keeps what is stored: a hidden choice or a failed role check
    // never turns an admin's "Everyone's" into "Mine".
    if (clean.options.surveyScope !== undefined) {
      const ws = await this.workspaceSettings(tech.workspaceId);
      const canChoose = ws.surveyResults && await this._canSeeAllSurveys(tech.email, tech.workspaceId).catch(() => false);
      if (!canChoose) {
        if (stored.options.surveyScope !== undefined) options.surveyScope = stored.options.surveyScope;
        else delete options.surveyScope;
      }
    }
    await prisma.notificationPreference.upsert({
      where: { workspaceId_technicianId: { workspaceId: tech.workspaceId, technicianId: tech.id } },
      update: { events, options },
      create: { workspaceId: tech.workspaceId, technicianId: tech.id, events, options },
    });
    return this.myStatus(email, tech.workspaceId);
  }

  /**
   * QA 11-17 #4: may this person choose (and get) everyone's survey results?
   * QA 11-19 #1: super admins and the workspace's admins only
   * (workspace_access.role 'admin'), not reviewers. Asked on save and on
   * every send. Never throws: false when it cannot tell.
   */
  async _canSeeAllSurveys(email, workspaceId) {
    try {
      const key = lc(email);
      if (!key) return false;
      const { getAdminEmails } = await import('../routes/auth.routes.js');
      if ((await getAdminEmails()).map(lc).includes(key)) return true;
      const { default: workspaceRepository } = await import('./workspaceRepository.js');
      const role = await workspaceRepository.getAccessRole(key, Number(workspaceId));
      return role === 'admin';
    } catch {
      return false;
    }
  }

  async connectMe(email, workspaceId) {
    const tech = await this._tech(email, workspaceId);
    await this.ensureConversation(tech.email, { reconnect: true });
    return this.myStatus(email, tech.workspaceId);
  }

  async sendTest(email, workspaceId) {
    const tech = await this._tech(email, workspaceId);
    const card = textCard('Test message from Ticket Pulse', [
      'This is what your ticket notifications look like. Choose what you are told about in Mail & alerts.',
    ], [{ type: 'Action.OpenUrl', title: 'Open Mail & alerts', url: `${baseUrl()}/mail-alerts` }]);
    await this._send(tech.email, card, { summary: 'Test message from Ticket Pulse', workspaceId: tech.workspaceId, technicianId: tech.id, eventKey: 'test' });
    return this.myStatus(email, tech.workspaceId);
  }

  async unmute(email, workspaceId, ticketId) {
    const tech = await this._tech(email, workspaceId);
    await prisma.ticketNotificationMute.deleteMany({ where: { technicianId: tech.id, ticketId: Number(ticketId) } });
    return this.myStatus(email, tech.workspaceId);
  }

  // ------------------------------------------------------------ admin API

  async adminStatus(workspaceId) {
    const probe = await bot.probe().catch((err) => ({ configured: bot.isTeamsConfigured(), error: err.message }));
    const settings = await this.workspaceSettings(workspaceId);
    const techs = await prisma.technician.findMany({ where: { workspaceId: Number(workspaceId), isActive: true, email: { not: null } }, select: { id: true, name: true, email: true }, orderBy: { name: 'asc' } });
    const convs = await prisma.teamsConversation.findMany({ where: { email: { in: techs.map((t) => lc(t.email)) } } });
    const byEmail = new Map(convs.map((c) => [c.email, c]));
    const since = new Date(Date.now() - 24 * 3600 * 1000);
    const counts = await prisma.teamsDelivery.groupBy({ by: ['status'], where: { workspaceId: Number(workspaceId), createdAt: { gte: since } }, _count: { _all: true } }).catch(() => []);
    const lastFailure = await prisma.teamsDelivery.findFirst({ where: { workspaceId: Number(workspaceId), status: 'failed' }, orderBy: { id: 'desc' }, select: { email: true, reason: true, createdAt: true } });
    // Part C: each person's last week of deliveries (any workspace - Teams is
    // per person), read once for the whole list. A failed read only loses the
    // counts; the list still shows.
    const week = techs.length ? await Promise.resolve().then(() => prisma.teamsDelivery.findMany({
      where: { email: { in: [...new Set(techs.map((t) => lc(t.email)))] }, createdAt: { gte: new Date(Date.now() - WEEK_MS) } },
      orderBy: { id: 'desc' },
      take: 20000,
      select: { email: true, status: true, reason: true, createdAt: true },
    })).catch(() => []) : [];
    const rowsByEmail = new Map();
    for (const r of week || []) {
      const k = lc(r.email);
      if (!rowsByEmail.has(k)) rowsByEmail.set(k, []);
      rowsByEmail.get(k).push(r);
    }
    const agents = techs.map((t) => {
      const c = byEmail.get(lc(t.email));
      const health = deriveTeamsStatus({ conv: c, rows: rowsByEmail.get(lc(t.email)) || [] });
      return {
        id: t.id, name: t.name, email: t.email,
        connected: Boolean(c?.conversationId) && !c?.disconnectedAt,
        disconnected: Boolean(c?.disconnectedAt),
        disconnectedAt: c?.disconnectedAt || null,
        disconnectedBy: c?.disconnectedBy || null,
        disconnectedBySelf: Boolean(c?.disconnectedAt) && Boolean(c?.disconnectedBy) && lc(c.disconnectedBy) === lc(t.email),
        lastError: c?.lastError || null,
        status: health.state,
        lastBlockedAt: health.lastBlockedAt,
        missed7d: health.missed7d,
        emailedInstead7d: health.emailedInstead7d,
        backoffUntil: health.backoffUntil,
      };
    });
    return {
      bot: { ...probe, appId: bot.teamsConfig().appId },
      settings,
      events: EVENTS,
      agents,
      health: {
        blocked: agents.filter((a) => a.status === 'blocked').length,
        disconnected: agents.filter((a) => a.status === 'disconnected').length,
        notConnected: agents.filter((a) => a.status === 'not_connected').length,
      },
      last24h: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
      lastFailure,
    };
  }

  /** Install the app + open the chat for every active agent (or the ids given). */
  async installForAgents(workspaceId, technicianIds = null) {
    const techs = await prisma.technician.findMany({
      where: { workspaceId: Number(workspaceId), isActive: true, email: { not: null }, ...(Array.isArray(technicianIds) && technicianIds.length ? { id: { in: technicianIds.map(Number) } } : {}) },
      select: { id: true, email: true },
    });
    // "Connect all agents" leaves people an admin disconnected alone; naming
    // someone (the row's Connect) is the explicit reconnect.
    const explicit = Array.isArray(technicianIds) && technicianIds.length > 0;
    const out = { connected: 0, failed: [], skippedDisconnected: 0, reinstalled: 0 };
    for (const t of techs) {
      try {
        const outcome = {};
        await this.ensureConversation(t.email, { reconnect: explicit, verifyInstall: explicit, outcome });
        out.connected++;
        if (outcome.reinstalled) out.reinstalled++;
      } catch (err) {
        if (err instanceof TeamsDisconnectedError) out.skippedDisconnected++;
        else out.failed.push({ email: t.email, error: err.message });
      }
    }
    return out;
  }

  /**
   * QA 10-01 #4: disconnect agents from the bot. Removes the Ticket Pulse app
   * from their Teams (best effort - a Graph refusal still disconnects them
   * here) and marks the row so nothing is sent or re-installed until someone
   * connects them again.
   */
  async disconnectAgents(workspaceId, technicianIds, actorEmail = null) {
    const ids = (Array.isArray(technicianIds) ? technicianIds : []).map(Number).filter(Number.isInteger);
    if (!ids.length) return { disconnected: 0, appRemoved: 0, failed: [] };
    const techs = await prisma.technician.findMany({
      where: { workspaceId: Number(workspaceId), id: { in: ids }, email: { not: null } },
      select: { id: true, email: true },
    });
    const out = { disconnected: 0, appRemoved: 0, failed: [] };
    for (const t of techs) {
      const key = lc(t.email);
      const row = await prisma.teamsConversation.findUnique({ where: { email: key } }).catch(() => null);
      let aad = row?.aadObjectId || null;
      try {
        if (!aad && bot.isTeamsConfigured()) aad = (await bot.findUser(key).catch(() => null))?.id || null;
        if (aad && bot.isTeamsConfigured()) {
          const r = await bot.uninstallForUser(aad);
          if (r === 'removed') out.appRemoved++;
        }
      } catch (err) {
        out.failed.push({ email: key, error: `App not removed from Teams: ${bot.describeError(err)}` });
      }
      await prisma.teamsConversation.upsert({
        where: { email: key },
        update: { conversationId: null, disconnectedAt: new Date(), disconnectedBy: actorEmail ? lc(actorEmail) : null, lastError: null },
        create: { email: key, aadObjectId: aad, disconnectedAt: new Date(), disconnectedBy: actorEmail ? lc(actorEmail) : null },
      });
      out.disconnected++;
    }
    logger.info(`Teams: ${out.disconnected} agent(s) disconnected in workspace ${workspaceId} by ${actorEmail || 'unknown'} (app removed for ${out.appRemoved})`);
    return out;
  }
}

/**
 * Only known keys and values survive. `personal` (an agent saving their own
 * choices) also keeps the personal-only options; workspace defaults drop them.
 */
export function cleanPrefs(input = {}, { personal = false } = {}) {
  const events = {};
  for (const [k, v] of Object.entries(input?.events || {})) if (EVENT_KEYS.has(k) && modeOk(k, v)) events[k] = v;
  const o = input?.options || {};
  const options = {};
  if (personal && typeof o.requesterTeamsChat === 'boolean') options.requesterTeamsChat = o.requesterTeamsChat;
  // QA 11-17 #2 / #4: personal only (a workspace default never opts anyone in).
  if (personal && Array.isArray(o.digestSlots)) options.digestSlots = cleanTimes(o.digestSlots).slice(0, 3);
  if (personal && SURVEY_SCOPES.includes(o.surveyScope)) options.surveyScope = o.surveyScope;
  if (typeof o.respectAway === 'boolean') options.respectAway = o.respectAway;
  if (typeof o.urgentBypassesQuiet === 'boolean') options.urgentBypassesQuiet = o.urgentBypassesQuiet;
  if (typeof o.dailyDigest === 'boolean') options.dailyDigest = o.dailyDigest;
  if (o.groupMinPriority !== undefined) options.groupMinPriority = Math.min(4, Math.max(1, Number(o.groupMinPriority) || 3));
  if (typeof o.digestTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(o.digestTime)) options.digestTime = o.digestTime;
  return { events, options };
}

/**
 * The closed state for an approval card addressed to `email`, or null while it
 * still waits for that person. Exported for tests.
 */
export function approvalClosedStage(ap, email) {
  const when = ap.decidedAt ? new Date(ap.decidedAt).toLocaleString('en-US', { timeZone: 'America/Vancouver', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : null;
  const where = ap.decidedVia === 'link' ? 'from the e-mail link' : 'in Ticket Pulse or Teams';
  const mine = lc(ap.approverEmail) === lc(email);
  if (ap.status === 'pending' || ap.status === 'info_requested') return null;
  if (ap.status === 'approved' || ap.status === 'rejected') {
    const verb = ap.status === 'approved' ? 'Approved' : 'Not approved';
    return {
      done: ap.status,
      headline: mine ? (ap.status === 'approved' ? 'You approved this' : 'You declined this') : verb,
      detail: [`Recorded ${where}${when ? ` on ${when}` : ''}`, ap.conditionNote ? `Condition: ${ap.conditionNote}` : null].filter(Boolean).join('. '),
    };
  }
  if (ap.status === 'escalated' || ap.status === 'forwarded') {
    const log = Array.isArray(ap.escalationLog) ? ap.escalationLog : [];
    const last = log[log.length - 1] || {};
    const to = Array.isArray(last.toEmails) && last.toEmails.length ? last.toEmails.join(', ') : 'the next approver';
    return { done: 'closed', word: 'Handed on', headline: 'Handed on', detail: `${ap.status === 'forwarded' ? 'Forwarded' : 'Escalated'} to ${to}${last.byName ? ` by ${last.byName}` : ''}. Nothing is needed from you.` };
  }
  if (closedByTicketClose(ap)) {
    // 20 Nov 2026: the ticket was closed while this waited — nobody decided it.
    return { done: 'closed', word: 'Closed', headline: 'No longer needed', detail: `The ticket was closed without a decision${when ? ` on ${when}` : ''}. Nothing is needed from you.` };
  }
  if (ap.status === 'closed') {
    return { done: 'closed', word: 'Closed', headline: mine ? 'You closed this approval' : 'Approval closed', detail: [closeReasonLabel(ap.closeReason), ap.decisionNote].filter(Boolean).join('. ') };
  }
  return { done: 'closed', word: 'Closed', headline: 'No longer needed', detail: ap.decisionNote || 'The request was cancelled.' };
}

const teamsNotificationService = new TeamsNotificationService();
export default teamsNotificationService;
export { TeamsNotificationService, eventText };
