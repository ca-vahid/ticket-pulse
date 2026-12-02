/**
 * QA 12-01 — approval questions must reach the person asked.
 *
 * Production: an approver asked an internal question at 6:59 PM; one e-mail
 * each went out and nothing else. Agents who request approvals rarely come
 * back to look, so the request just waited. Three parts:
 *
 *  1. When a question is posted, each person in To who works in the
 *     workspace also gets a Teams card (approvalConversationService.postMessage
 *     → teamsNotificationService.notifyApprovalQuestion).
 *  2. reminders: an INTERNAL question still unanswered while the approval is
 *     open is sent again to each person in To who is still on the request
 *     (their own approval row is open, or they are the requesting agent) —
 *     the same per-person internal e-mail with a fresh reply token, subject
 *     "Reminder: …", plus the Teams card. The first goes on the first
 *     working morning after 16 business hours, then one per working day, at
 *     most 3 per person per question, and only inside the morning send
 *     window (working start to start + 2 h, or the day's end if earlier;
 *     Mon–Fri 08:00–10:00 Pacific without a calendar). Questions asked before
 *     the feature first ran (app_settings approval_question_reminders_since)
 *     are never reminded.
 *     The ticket_activities row each reminder writes (approval_question_reminder,
 *     details { messageId, recipient.email, reminder }) is the ledger AND the
 *     claim: it is written first, under a per-(question, person) advisory
 *     lock, and the reminder goes only when the write succeeded. No new
 *     table or column. Runs from the time-trigger worker's 5-minute tick.
 *     Fails closed: a read or a claim that fails stops the sweep.
 *  3. waitingOnMe(): the questions waiting for the signed-in person's answer,
 *     for GET /api/approvals/waiting-on-me and the ticket's Approvals tab.
 *
 * "Answered" for a person: any 'answer' to that question, or any later
 * message in the same request written by that person.
 */
import { formatInTimeZone } from 'date-fns-tz';
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import businessCalendarService from './businessCalendarService.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import { approvalActivitySummary, excerpt, person } from './approvalActivityLog.js';

export const QUESTION_REMINDER_AFTER_MINUTES = 16 * 60;
export const MAX_QUESTION_REMINDERS = 3;
export const REMINDER_ACTIVITY = 'approval_question_reminder';
export const SEND_WINDOW_MINUTES = 120;
export const REMINDERS_SINCE_KEY = 'approval_question_reminders_since';
const OPEN_STATUSES = ['pending', 'info_requested'];
const DEFAULT_MORNING = '08:00';
const DEFAULT_TIMEZONE = 'America/Vancouver';
// Questions older than this are left alone (three reminders are long done).
const LOOKBACK_DAYS = 30;
const WAITING_LOOKBACK_DAYS = 90;
const MAX_REMINDERS_PER_SWEEP = 100;
const SINCE_TTL_MS = 5 * 60 * 1000;

const lc = (v) => String(v || '').trim().toLowerCase();
const validDate = (value) => {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

/** The group key a message carries for an approval row (rows without a group use `single-<id>`). */
const groupKeyOf = (row) => row.requestGroupId || `single-${row.id}`;

/**
 * Is question `q` still waiting for `email`? `later` = the messages of the
 * same request written after it (any order). Pure.
 */
export function waitingFor(q, later = [], email) {
  const me = lc(email);
  if (!me || lc(q?.authorEmail) === me) return false;
  if (!(q?.toEmails || []).map(lc).includes(me)) return false;
  for (const m of later) {
    if (!m || m.requestGroupId !== q.requestGroupId || Number(m.id) <= Number(q.id)) continue;
    if (m.kind === 'answer' && Number(m.inReplyToId) === Number(q.id)) return false;
    if (lc(m.authorEmail) === me) return false;
  }
  return true;
}

// ------------------------------------------------------------ the schedule

const localDate = (at, tz) => formatInTimeZone(new Date(at), tz, 'yyyy-MM-dd');
const dayOfWeekOf = (dateStr) => new Date(`${dateStr}T00:00:00Z`).getUTCDay();
/** A local HH:mm on a local date as an instant (noon-offset trick: DST-safe). */
const localInstant = (dateStr, hhmm, tz) => new Date(`${dateStr}T${hhmm}:00${formatInTimeZone(new Date(`${dateStr}T12:00:00Z`), tz, 'XXX')}`);

/** The business-day morning (the day's opening time, else 08:00) of a local date. */
export function morningOf(dateStr, { calendar = null, timezone = DEFAULT_TIMEZONE } = {}) {
  const tz = calendar?.timezone || timezone || DEFAULT_TIMEZONE;
  const start = calendar?.byDay?.get?.(dayOfWeekOf(dateStr))?.startTime || DEFAULT_MORNING;
  return localInstant(dateStr, start, tz);
}

/** The first business-day morning at or after `at`. */
export function morningAtOrAfter(at, { calendar = null, timezone = DEFAULT_TIMEZONE } = {}) {
  const tz = calendar?.timezone || timezone || DEFAULT_TIMEZONE;
  let day = localDate(at, tz);
  if (!businessCalendarService.isWorkingDate(day, calendar) || morningOf(day, { calendar, timezone: tz }) < new Date(at)) {
    day = businessCalendarService.nextBusinessDate(day, calendar);
  }
  return morningOf(day, { calendar, timezone: tz });
}

/**
 * Review (QA 12-01): reminders go only in the working morning — today is a
 * working day and `now` is between the day's opening time and two hours
 * later (or the day's closing time, if earlier). Without a calendar:
 * Monday–Friday 08:00–10:00 Pacific. Outside it, they wait for the next
 * working morning.
 */
export function inSendWindow(now, { calendar = null, timezone = DEFAULT_TIMEZONE } = {}) {
  const tz = calendar?.timezone || timezone || DEFAULT_TIMEZONE;
  const at = new Date(now);
  const day = localDate(at, tz);
  if (!businessCalendarService.isWorkingDate(day, calendar)) return false;
  const start = morningOf(day, { calendar, timezone: tz });
  let end = new Date(start.getTime() + SEND_WINDOW_MINUTES * 60_000);
  const closes = calendar?.byDay?.get?.(dayOfWeekOf(day))?.endTime;
  if (closes) {
    const close = localInstant(day, closes, tz);
    if (close < end) end = close;
  }
  return at >= start && at < end;
}

/**
 * When reminder number sent+1 is due, or null when all are sent.
 *   first: the business-day morning at or after askedAt + 16 business hours
 *   next:  the morning of the next business day after the last reminder
 */
export async function nextReminderAt({ askedAt, sent = 0, lastSentAt = null, calendar = null, timezone = DEFAULT_TIMEZONE, workspaceId = null }) {
  if (sent >= MAX_QUESTION_REMINDERS) return null;
  const tz = calendar?.timezone || timezone || DEFAULT_TIMEZONE;
  if (!sent || !lastSentAt) {
    const due = await businessCalendarService.addBusinessMinutes(new Date(askedAt), QUESTION_REMINDER_AFTER_MINUTES, { workspaceId, calendar });
    return morningAtOrAfter(due, { calendar, timezone: tz });
  }
  return morningOf(businessCalendarService.nextBusinessDate(localDate(lastSentAt, tz), calendar), { calendar, timezone: tz });
}

// ------------------------------------------------------------ backlog guard

let cachedSince = null; // { value, at }
/** Test hook. */
export function _resetReminderState() { cachedSince = null; notOnRequest.clear(); }

/**
 * Review (QA 12-01): questions asked before this feature first ran are never
 * reminded. The moment is app_settings approval_question_reminders_since,
 * written lazily (now) the first time it is read and missing; a malformed
 * value is replaced with now. Any read or write failure answers `now` (not
 * cached), so nothing back-dated is ever reminded.
 */
export async function remindersSince(now = new Date()) {
  if (cachedSince && Date.now() - cachedSince.at < SINCE_TTL_MS) return cachedSince.value;
  const remember = (value) => { cachedSince = { value, at: Date.now() }; return value; };
  try {
    const row = await Promise.resolve().then(() => prisma.appSettings.findUnique({ where: { key: REMINDERS_SINCE_KEY } }));
    const stored = validDate(row?.value);
    if (stored) return remember(stored);
    const at = new Date(now);
    if (row) {
      await prisma.appSettings.update({ where: { key: REMINDERS_SINCE_KEY }, data: { value: at.toISOString() } });
      return remember(at);
    }
    try {
      await prisma.appSettings.create({
        data: { key: REMINDERS_SINCE_KEY, value: at.toISOString(), description: 'Approval question reminders: only questions asked after this moment are reminded (backlog guard, QA 12-01).' },
      });
      return remember(at);
    } catch {
      const again = await Promise.resolve().then(() => prisma.appSettings.findUnique({ where: { key: REMINDERS_SINCE_KEY } }));
      const theirs = validDate(again?.value);
      return theirs ? remember(theirs) : new Date(now);
    }
  } catch (err) {
    logger.warn(`Approval reminder backlog moment unreadable, counting from now (non-fatal): ${err.message}`);
    return new Date(now);
  }
}

// ------------------------------------------------------------ shared reads

/**
 * Later messages of these requests, and the OPEN approval rows of each
 * request (group key → rows). Reads directly: a failure throws, and every
 * caller fails closed (a failed read is never "nothing since").
 */
async function requestState(questions) {
  const groups = [...new Set(questions.map((q) => q.requestGroupId))];
  if (!groups.length) return { later: [], openByGroup: new Map() };
  const minId = Math.min(...questions.map((q) => Number(q.id)));
  const singleIds = groups.filter((g) => /^single-\d+$/.test(g)).map((g) => Number(g.slice(7)));
  const realGroups = groups.filter((g) => !/^single-\d+$/.test(g));
  const [later, open] = await Promise.all([
    prisma.approvalMessage.findMany({
      where: { requestGroupId: { in: groups }, id: { gt: minId } },
      select: { id: true, kind: true, inReplyToId: true, authorEmail: true, requestGroupId: true },
    }),
    prisma.ticketApproval.findMany({
      where: {
        status: { in: OPEN_STATUSES },
        OR: [
          ...(realGroups.length ? [{ requestGroupId: { in: realGroups } }] : []),
          ...(singleIds.length ? [{ id: { in: singleIds } }] : []),
        ],
      },
      orderBy: { id: 'desc' },
    }),
  ]);
  if (!Array.isArray(later) || !Array.isArray(open)) throw new Error('approval request state unreadable');
  const openByGroup = new Map();
  for (const row of open) {
    const key = groupKeyOf(row);
    if (!openByGroup.has(key)) openByGroup.set(key, []);
    openByGroup.get(key).push(row);
  }
  return { later, openByGroup };
}

// ------------------------------------------------------------ waiting on me

/**
 * Questions waiting for this person's answer, oldest first. Any failed read
 * answers [] (never a question that may already be answered).
 * @returns [{ ticketId, ticketRef, subject, approvalId, questionId, excerpt, askedByName, askedAt }]
 */
export async function waitingOnMe(workspaceId, email, { ticketId = null, now = new Date() } = {}) {
  const me = lc(email);
  if (!me || !Number(workspaceId)) return [];
  try {
    const questions = await prisma.approvalMessage.findMany({
      where: {
        workspaceId: Number(workspaceId),
        kind: 'question',
        toEmails: { has: me },
        createdAt: { gte: new Date(new Date(now).getTime() - WAITING_LOOKBACK_DAYS * 86400_000) },
        ...(ticketId ? { ticketId: Number(ticketId) } : {}),
      },
      orderBy: { id: 'asc' },
      take: 200,
    });
    if (!questions?.length) return [];
    const { later, openByGroup } = await requestState(questions);
    const waiting = questions.filter((q) => openByGroup.has(q.requestGroupId) && waitingFor(q, later, me));
    if (!waiting.length) return [];
    const tickets = await prisma.ticket.findMany({
      where: { id: { in: [...new Set(waiting.map((q) => q.ticketId))] }, workspaceId: Number(workspaceId) },
      select: { id: true, subject: true, origin: true, nativeNumber: true, freshserviceTicketId: true },
    });
    const ticketById = new Map((tickets || []).map((t) => [t.id, t]));
    return waiting
      .filter((q) => ticketById.has(q.ticketId))
      .map((q) => {
        const t = ticketById.get(q.ticketId);
        return {
          ticketId: t.id,
          ticketRef: ticketDisplayRef(t),
          subject: t.subject || '',
          approvalId: q.approvalId || openByGroup.get(q.requestGroupId)?.[0]?.id || null,
          questionId: q.id,
          excerpt: excerpt(q.bodyText),
          askedByName: q.authorName || person(q.authorEmail).name || 'Someone',
          askedAt: new Date(q.createdAt).toISOString(),
        };
      });
  } catch (err) {
    logger.warn(`Approval questions waiting on ${me} not read (non-fatal): ${err.message}`);
    return [];
  }
}

/** The newest question on this ticket waiting for this person, shaped for the Approvals tab; null when none. */
export async function waitingOnMeForTicket(workspaceId, email, ticketId) {
  const items = await waitingOnMe(workspaceId, email, { ticketId });
  const q = items[items.length - 1];
  return q ? { questionId: q.questionId, askedByName: q.askedByName, askedAt: q.askedAt, excerpt: q.excerpt } : null;
}

// ------------------------------------------------------------ reminders

/** Reminders already sent, keyed `${messageId}|${email}` → { count, last }. Throws when unreadable. */
async function sentReminders(ticketIds) {
  const rows = await prisma.ticketActivity.findMany({
    where: { activityType: REMINDER_ACTIVITY, ticketId: { in: ticketIds } },
    select: { performedAt: true, details: true },
  });
  if (!Array.isArray(rows)) throw new Error('reminder ledger unreadable');
  const out = new Map();
  for (const r of rows) {
    const key = `${Number(r.details?.messageId)}|${lc(r.details?.recipient?.email)}`;
    const cur = out.get(key) || { count: 0, last: null };
    cur.count += 1;
    if (!cur.last || new Date(r.performedAt) > cur.last) cur.last = new Date(r.performedAt);
    out.set(key, cur);
  }
  return out;
}

/** Is this person still on the request: their own approval row is open, or they asked for it? */
export function stillOnRequest(email, openRows = []) {
  const me = lc(email);
  return Boolean(me) && openRows.some((r) => lc(r.approverEmail) === me || lc(r.requestedBy) === me);
}

/**
 * The claim: under a transaction-scoped advisory lock for (question,
 * person), check the ledger still holds exactly the reminders this sweep
 * counted, then write reminder number n. → { row } claimed | { skip }
 * someone else claimed it first. A database error throws.
 */
async function claimReminder({ q, approval, email, who, n, category }) {
  return prisma.$transaction(async (tx) => {
    const key = `approval-question-reminder:${q.id}:${email}`;
    const lock = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(hashtext(${key})) AS locked`;
    if (!lock?.[0]?.locked) return { skip: 'locked' };
    const already = await tx.ticketActivity.count({
      where: {
        ticketId: q.ticketId,
        activityType: REMINDER_ACTIVITY,
        AND: [
          { details: { path: ['messageId'], equals: q.id } },
          { details: { path: ['recipient', 'email'], equals: email } },
        ],
      },
    });
    if (already !== n - 1) return { skip: 'already_sent' };
    const details = {
      messageId: q.id, approvalId: approval.id, requestGroupId: approval.requestGroupId || null,
      recipient: person(email, who?.name), reminder: n, maxReminders: MAX_QUESTION_REMINDERS,
      askedBy: person(q.authorEmail, q.authorName), askedByName: q.authorName || person(q.authorEmail).name,
      askedAt: new Date(q.createdAt).toISOString(), channels: [], category: category || null,
    };
    details.summary = approvalActivitySummary(REMINDER_ACTIVITY, details, 'Ticket Pulse');
    const row = await tx.ticketActivity.create({
      data: { ticketId: q.ticketId, activityType: REMINDER_ACTIVITY, performedBy: 'Ticket Pulse', performedAt: new Date(), details },
    });
    return { row: row || null, details };
  });
}

// People in To who are not on the request any more (or are the requester):
// remembered per process so participants() is not re-read every five minutes.
const notOnRequest = new Set();
let sweeping = false;

/**
 * Send the reminders that are due. One pass; never throws. Fails closed:
 * a failed read or claim stops the pass (`aborted`).
 * @returns {{ questions, reminded, skipped, aborted? }}
 */
export async function sweepQuestionReminders({ now = new Date(), conversation = null, teams = null } = {}) {
  const out = { questions: 0, reminded: 0, skipped: 0 };
  if (sweeping) return { ...out, busy: true };
  sweeping = true;
  try {
    const at = new Date(now);
    const since = await remindersSince(at);
    const lookback = new Date(at.getTime() - LOOKBACK_DAYS * 86400_000);
    // Business time never runs faster than the wall clock: anything asked less
    // than 16 hours ago cannot be due. Nothing from before the feature ran.
    const questions = await prisma.approvalMessage.findMany({
      where: {
        kind: 'question',
        audience: 'internal',
        createdAt: {
          gt: since > lookback ? since : lookback,
          lte: new Date(at.getTime() - QUESTION_REMINDER_AFTER_MINUTES * 60_000),
        },
      },
      orderBy: { id: 'asc' },
      take: 500,
    });
    if (!Array.isArray(questions)) throw new Error('approval questions unreadable');
    if (!questions.length) return out;
    const { later, openByGroup } = await requestState(questions);
    const live = questions.filter((q) => openByGroup.has(q.requestGroupId)
      && !later.some((m) => m.kind === 'answer' && Number(m.inReplyToId) === Number(q.id) && m.requestGroupId === q.requestGroupId));
    out.questions = live.length;
    if (!live.length) return out;

    const sent = await sentReminders([...new Set(live.map((q) => q.ticketId))]);
    const calendars = new Map();
    const calendarFor = async (wsId) => {
      if (!calendars.has(wsId)) {
        const cal = await businessCalendarService.loadCalendarSafe(wsId);
        // No calendar: Monday–Friday, 08:00 Pacific.
        calendars.set(wsId, { calendar: cal, timezone: cal?.timezone || DEFAULT_TIMEZONE });
      }
      return calendars.get(wsId);
    };
    const conv = conversation || (await import('./approvalConversationService.js')).default;
    const teamsSvc = teams || (await import('./teamsNotificationService.js')).default;

    for (const q of live) {
      if (out.reminded >= MAX_REMINDERS_PER_SWEEP) break;
      const { calendar, timezone } = await calendarFor(q.workspaceId);
      if (!inSendWindow(at, { calendar, timezone })) continue; // the next working morning
      const openRows = openByGroup.get(q.requestGroupId) || [];
      const due = [];
      for (const email of [...new Set((q.toEmails || []).map(lc))]) {
        const mark = `${q.id}|${email}`;
        if (notOnRequest.has(mark)) continue;
        if (!waitingFor(q, later, email)) continue;
        // Only people still on the request: escalated, forwarded and
        // superseded approvers are done with it.
        if (!stillOnRequest(email, openRows)) { notOnRequest.add(mark); out.skipped += 1; continue; }
        const prior = sent.get(mark) || { count: 0, last: null };
        if (prior.count >= MAX_QUESTION_REMINDERS) continue;
        const when = await nextReminderAt({ askedAt: q.createdAt, sent: prior.count, lastSentAt: prior.last, calendar, timezone, workspaceId: q.workspaceId });
        if (when && when <= at) due.push({ email, n: prior.count + 1 });
      }
      if (!due.length) continue;

      const approval = openRows[0];
      const parts = await conv.participants(approval);
      if (!parts?.ticket) { out.skipped += due.length; continue; }
      const known = new Map([parts.requester, parts.agent, ...(parts.approvers || [])].filter(Boolean).map((p) => [p.email, p]));
      const category = approval.approvalCategoryId
        ? await prisma.approvalCategory.findUnique({ where: { id: approval.approvalCategoryId }, select: { name: true } }).catch(() => null)
        : null;
      for (const { email, n } of due) {
        const who = known.get(email);
        // The requester never gets an internal message.
        if (!who || who.role === 'requester') { notOnRequest.add(`${q.id}|${email}`); out.skipped += 1; continue; }
        // Claim first: the ledger row is written before anything is sent.
        const claim = await claimReminder({ q, approval, email, who, n, category: category?.name || null });
        if (claim?.skip) { out.skipped += 1; continue; }
        if (!claim?.row) throw new Error(`reminder ${n} for question ${q.id} could not be recorded`);
        const channels = [];
        if (await conv.sendQuestionReminder(approval, parts, q, who, { reminder: n }).catch(() => false)) channels.push('e-mail');
        const teamsOut = await teamsSvc.notifyApprovalQuestion({
          workspaceId: q.workspaceId, ticket: parts.ticket, messageId: q.id,
          recipients: [{ email, name: who.name }], askedByName: q.authorName || person(q.authorEmail).name, askedByEmail: q.authorEmail,
          excerpt: excerpt(q.bodyText), categoryName: category?.name || null, reminder: n,
        }).catch(() => []);
        if ((teamsOut || []).some((r) => r.status === 'sent')) channels.push('Teams');
        // What actually went, on the claimed row (best effort).
        const details = { ...claim.details, channels };
        details.summary = approvalActivitySummary(REMINDER_ACTIVITY, details, 'Ticket Pulse');
        await Promise.resolve()
          .then(() => prisma.ticketActivity.update({ where: { id: claim.row.id }, data: { details } }))
          .catch((err) => logger.warn(`Reminder row ${claim.row.id} channels not saved (non-fatal): ${err.message}`));
        out.reminded += 1;
      }
    }
    if (out.reminded) logger.info(`Approval question reminders: ${out.reminded} sent (${out.questions} open question${out.questions === 1 ? '' : 's'})`);
    return out;
  } catch (err) {
    logger.warn(`Approval question reminder sweep stopped (fails closed): ${err.message}`);
    return { ...out, aborted: true };
  } finally {
    sweeping = false;
  }
}

export default { waitingOnMe, waitingOnMeForTicket, sweepQuestionReminders, nextReminderAt, waitingFor, inSendWindow, remindersSince };
