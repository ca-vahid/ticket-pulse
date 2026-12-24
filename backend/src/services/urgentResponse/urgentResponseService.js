import prisma from '../prisma.js';
import logger from '../../utils/logger.js';
import {
  AuthorizationError, ConflictError, NotFoundError, ValidationError,
} from '../../utils/errors.js';
import { ackUrl, smsExpiry } from './ackToken.js';
import { ticketDisplayRef } from '../../utils/ticketOrigin.js';
import businessCalendarService from '../businessCalendarService.js';
import ticketActivityRepository from '../ticketActivityRepository.js';
import settingsService, { soft } from './settingsService.js';
import onCallService from './onCallService.js';
import groupCoordinatorService from '../groupCoordinatorService.js';
import workspaceCoordinatorService from '../workspaceCoordinatorService.js';
import {
  LAYERS, PRIORITY_LABELS, UNDOABLE_ACTIONS,
  atWork, awayPhrase, leaveConfirmText, localParts, zoneCity, minutesToTime, nobodyAtWorkLine, normalizeSettings, rankResponders, responderPhrase, sentenceFor, validateSettings,
} from './rules.js';

/**
 * Urgent response — the engine (plans/URGENT_RESPONSE_PLAN.md).
 *
 * The rule: an Urgent ticket always has an owner who is at work, and somebody
 * touches it within N minutes. Three layers, all deterministic:
 *   1. when assigning  — guardAutoAssignment(), called by the AI pipeline;
 *   2. when it becomes urgent — the sweep finds a ticket that entered scope
 *      while its owner is not at work and moves it (or only tells, when the
 *      owner was assigned by hand);
 *   3. if nobody touches it — a clock in business minutes: the people at work
 *      are told, then the ticket moves, at most maxMoves times, then the
 *      coordinator.
 *
 * The sweep is a RECONCILER, not event-driven: ten code paths can raise a
 * priority and most record no event, so every minute it looks at what is in
 * scope now and at the clocks that are running. One clock row per ticket
 * (urgent_response_clocks) is the whole state; every step first claims the
 * row with a guarded updateMany, and every notice carries a dedupe key, so a
 * crash or a restart cannot act twice.
 *
 * Shadow (mode 'observe'): everything is worked out and logged with
 * shadow = true; nothing is sent, nothing moves, and a clock ends after its
 * first "would have moved" row.
 *
 * Nothing here ever notifies the requester.
 */

const SWEEP_INTERVAL_MS = 60 * 1000;
/** Integration sandboxes: never swept. */
const SANDBOX_WORKSPACES = [6, 7, 8];
const TICKET_BATCH = 200;
const CLOCK_BATCH = 50;
const MAX_CLOCKS_PER_SWEEP = 200;
const MAX_MARKERS_PER_SWEEP = 500;
const MAX_BASELINE_PAGES = 25;
const MAX_MOVE_ATTEMPTS = 3;
const MAX_TECHNICIANS = 500;
const COVER_CHECK_EVERY_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const PREVIEW_ROWS = 2000;
const PREVIEW_CHUNK = 200;
const PREVIEW_THREAD_CHUNK = 50;

const ACTIVE_STATES = ['running', 'waiting'];
/** A stopped clock with one of these reasons does not start again while the owner stays the same. */
const NO_RESTART_REASONS = ['touched', 'undone', 'baseline', 'coordinator', 'shadow_done', 'moved', 'failed', 'acknowledged'];
/** QA 12-21: activity types that put a ticket with somebody. */
const ASSIGN_ACTIVITY_TYPES = ['assigned', 'reassigned', 'picked', 'self_picked', 'coordinator_assigned'];
/** QA 12-21 optional sensor: the owner viewing for this long pauses the clock for VIEW_PAUSE_MINUTES. */
export const VIEW_ACK_SECONDS = 60;
export const VIEW_PAUSE_MINUTES = 30;
/** Heartbeats further apart than this start the count again (the page was hidden or closed in between). */
const VIEW_GAP_MS = 45 * 1000;
/** At most one heartbeat per ticket and person is looked at in this window. */
const VIEW_MIN_INTERVAL_MS = 15 * 1000;
const AGENT_EVENT_TYPES = ['reply', 'note', 'forward', 'public_reply', 'private_note'];
const FS_AGENT_EVENT_TYPES = ['public_reply', 'private_note', 'forward'];
/** How long the on-call person's own hand-back keeps a ticket from being paged to them again. */
const ON_CALL_HANDBACK_HOURS = 12;
const HAND_METHODS = ['coordinator_assigned', 'self_picked'];

/** Our own writes: never a touch, never "assigned by hand". */
const ACTOR = { name: 'Ticket Pulse (urgent response)', role: 'automation', actorKind: 'system' };

const STAT_KEYS = Object.freeze({
  redirected: 'redirected',
  held: 'held',
  moved: 'moved',
  told_owner_away: 'toldOwnerAway',
  team_told: 'teamTold',
  coordinator: 'coordinator',
  on_call_assigned: 'onCallAssigned',
  undone: 'undone',
});
/** `moved` is also split by layer: raiseMoved + clockMoved = moved. */
const emptyCounts = () => ({ ...Object.fromEntries(Object.values(STAT_KEYS).map((k) => [k, 0])), raiseMoved: 0, clockMoved: 0 });

const TECH_SELECT = {
  id: true, name: true, email: true, isActive: true, assignableOnly: true, origin: true, freshserviceId: true,
  timezone: true, workStartTime: true, workEndTime: true,
};
const LEAVE_SELECT = {
  technicianId: true, leaveDate: true, category: true, leaveTypeName: true, status: true, isFullDay: true, halfDayPart: true, startMinute: true, endMinute: true,
};
const TICKET_SELECT = {
  id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true, status: true, priority: true,
  assessedPriorityId: true, assignedTechId: true, assignedAt: true, assignedBy: true, isSelfPicked: true, parkedUntil: true, groupId: true, internalGroupId: true,
  internalCategoryId: true, internalSubcategoryId: true, createdAt: true,
  requester: { select: { name: true, email: true } },
};

const lc = (v) => String(v ?? '').trim().toLowerCase();
const uniq = (list) => [...new Set(list)];
const who = (id, name) => (id === null || id === undefined ? null : { id, name: name || `Technician ${id}` });
const nameOf = (tech, id = null) => tech?.name || (id ? `Technician ${id}` : 'the owner');
/** The priority layer 1 judges: the run's assessed priority, then the ticket's assessed, then its own. */
const assignPriorityOf = (row, assessedPriorityId) => [Number(assessedPriorityId), Number(row?.assessedPriorityId), Number(row?.priority)]
  .find((p) => [1, 2, 3, 4].includes(p)) ?? null;
const priorityWord = (p) => PRIORITY_LABELS[Number(p)] || 'Urgent';
const isPositiveId = (n) => Number.isInteger(n) && n > 0;
const away = (reason) => ({ atWork: false, reason, startsInMinutes: null, nextStartAt: null, nextStartLocal: null });

/** The priorities layers 2 and 3 watch. */
function scopeOf(settings) {
  return uniq([...(settings.raiseEnabled ? settings.raisePriorities : []), ...(settings.clockEnabled ? settings.clockPriorities : [])]);
}
const clockCovers = (settings, priority) => settings.clockEnabled && settings.clockPriorities.includes(priority);
const raiseCovers = (settings, priority) => settings.raiseEnabled && settings.raisePriorities.includes(priority);

/**
 * Is this thread entry an agent's work on the ticket?
 * FS-synced entries carry no authorType: there the event type says who wrote.
 * Nothing the requester or the system does counts, and neither do our own
 * writes (the pipeline's "[Ticket Pulse]" note, FreshService's echo of a move).
 */
export function threadEntryIsTouch(entry, { isOurs, requester, countsAsRealActivity }) {
  const author = lc(entry.authorType);
  const type = lc(entry.eventType);
  const actor = lc(entry.actorName);
  if (author === 'system' || author === 'requester') return false;
  if (actor.startsWith('ticket pulse')) return false;
  // Written in Ticket Pulse by a signed-in agent: a touch, even when that person's name is also the FreshService API key owner's.
  if (author === 'agent' && entry.source === 'ticketpulse_user') return AGENT_EVENT_TYPES.includes(type);
  if (isOurs(actor)) return false;
  if (String(entry.bodyText || entry.content || '').trimStart().startsWith('[Ticket Pulse]')) return false;
  // An agent answering from their own mailbox arrives as "incoming" but is stamped agent.
  if (author === 'agent') return AGENT_EVENT_TYPES.includes(type);
  if (type === 'customer_reply' || entry.incoming === true) return false;
  if (entry.source === 'freshservice_activity') {
    if (!actor || !countsAsRealActivity(entry)) return false;
    if (requester?.name && actor === requester.name) return false;
    if (requester?.email && lc(entry.actorEmail) === requester.email) return false;
    return true;
  }
  return FS_AGENT_EVENT_TYPES.includes(type);
}

class UrgentResponseService {
  constructor() {
    this._timer = null;
    this._running = false;
    /** workspaceId → when the on-call cover check last ran (it dedupes durably itself). */
    this._coverCheckedAt = new Map();
    /** `${ticketId}:${technicianId}` → { since, last } of the owner's view heartbeats (QA 12-21 sensor). */
    this._views = new Map();
  }

  // ---- the worker ------------------------------------------------------------

  start() {
    if (this._timer || process.env.URGENT_RESPONSE_SWEEP_ENABLED === 'false') return;
    this._timer = setInterval(() => { this.sweep().catch((err) => logger.warn(`Urgent response sweep failed: ${err.message}`)); }, SWEEP_INTERVAL_MS);
    this._timer.unref?.();
    logger.info(`Urgent response sweep started (every ${SWEEP_INTERVAL_MS / 1000}s)`);
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  /**
   * One pass over every workspace whose mode is not off: baseline when asked,
   * evaluate the active clocks, then look for tickets that entered scope.
   * Sequential and bounded; never throws.
   */
  async sweep({ now = new Date() } = {}) {
    if (this._running) return { skipped: true };
    this._running = true;
    const out = { workspaces: 0, baselined: 0, started: 0, stopped: 0, told: 0, moved: 0, held: 0, failed: 0, errors: 0 };
    try {
      // null = the table could not be read: do nothing at all (never "every workspace is off").
      const rows = await soft(() => prisma.urgentResponseSettings.findMany({
        where: { mode: { in: ['observe', 'live'] }, workspaceId: { notIn: SANDBOX_WORKSPACES } },
        select: { workspaceId: true, mode: true, baselinedAt: true },
        orderBy: { workspaceId: 'asc' },
        take: 50,
      }), null);
      if (!rows) return out;

      // Clocks of a workspace that was switched off end here, so switching it on again starts clean.
      await soft(() => prisma.urgentResponseClock.updateMany({
        where: { state: { in: ACTIVE_STATES }, workspaceId: { notIn: rows.map((r) => r.workspaceId) } },
        data: { state: 'stopped', stoppedAt: now, stopReason: 'mode_off' },
      }));

      for (const row of rows) {
        out.workspaces += 1;
        try {
          await this._sweepWorkspace(row, now, out);
        } catch (err) {
          out.errors += 1;
          logger.warn(`Urgent response: sweep of workspace ${row.workspaceId} failed: ${err.message}`);
        }
      }
    } catch (err) {
      out.errors += 1;
      logger.warn(`Urgent response sweep failed: ${err.message}`);
    } finally {
      this._running = false;
    }
    return out;
  }

  async _sweepWorkspace(row, now, out) {
    const ws = row.workspaceId;
    await this._coverCheck(ws, now);
    // QA 12-17 review: settings that could not be read are never swept with row.mode on the defaults.
    const saved = await settingsService.getSettings(ws, { suggest: false });
    if (saved.unreadable) {
      logger.warn(`Urgent response: settings of workspace ${ws} could not be read; this sweep leaves it alone`);
      return;
    }
    const ctx = await this._context(ws, now, { mode: row.mode, settings: saved });
    ctx.openStatuses = await this._openStatuses(ws);
    if (!row.baselinedAt) out.baselined += await this._baseline(ctx);
    await this._forgetLeft(ctx);
    await this._evaluateClocks(ctx, out);
    await this._discover(ctx, out);
  }

  /** The on-call "needs cover" check, at most once an hour per workspace. Never throws. */
  async _coverCheck(workspaceId, now) {
    const last = this._coverCheckedAt.get(workspaceId) || 0;
    if (now.getTime() - last < COVER_CHECK_EVERY_MS && now.getTime() >= last) return;
    this._coverCheckedAt.set(workspaceId, now.getTime());
    try {
      await onCallService.dailyCoverCheck(workspaceId, now);
    } catch (err) {
      logger.warn(`Urgent response: cover check failed for workspace ${workspaceId}: ${err.message}`);
    }
  }

  // ---- shared reads ----------------------------------------------------------

  /**
   * Everything one pass needs about a workspace, read once: the saved settings
   * (never the suggested on-call order), the business calendar, the active
   * team with its leave. `mode` 'live' acts; anything else is Shadow.
   */
  async _context(workspaceId, now, { mode = null, settings = null, leaveFrom = null } = {}) {
    const ws = Number(workspaceId);
    const saved = settings || await settingsService.getSettings(ws, { suggest: false });
    const calendar = await soft(() => businessCalendarService.loadCalendar(ws), null);
    const timezone = calendar?.timezone || await settingsService.timezone(ws);
    const technicians = await soft(() => prisma.technician.findMany({
      where: { workspaceId: ws, isActive: true },
      select: TECH_SELECT,
      orderBy: { id: 'asc' },
      take: MAX_TECHNICIANS,
    }), []);
    const ctx = {
      workspaceId: ws,
      now,
      settings: saved,
      mode: mode || saved.mode,
      shadow: (mode || saved.mode) !== 'live',
      scope: scopeOf(saved),
      calendar,
      timezone,
      technicians,
      techById: new Map(technicians.map((t) => [t.id, t])),
      leavesByTech: new Map(),
      // atWork() looks two weeks ahead for "starts at …".
      leaveWindow: { gte: new Date((leaveFrom || now).getTime() - 2 * DAY_MS), lte: new Date(now.getTime() + 15 * DAY_MS) },
      isBusinessDay: calendar ? (dateStr, dayOfWeek) => calendar.byDay.has(dayOfWeek) && !calendar.isHolidayDate(dateStr) : undefined,
      openStatuses: null,
      serviceAccounts: null,
    };
    await this._loadLeaves(ctx, technicians.map((t) => t.id));
    return ctx;
  }

  async _loadLeaves(ctx, technicianIds) {
    const ids = technicianIds.filter((id) => !ctx.leavesByTech.has(id));
    if (!ids.length) return;
    for (const id of ids) ctx.leavesByTech.set(id, []);
    const rows = await soft(() => prisma.technicianLeave.findMany({
      where: { technicianId: { in: ids }, status: 'APPROVED', leaveDate: ctx.leaveWindow },
      select: LEAVE_SELECT,
      take: 5000,
    }), []);
    for (const row of rows) ctx.leavesByTech.get(row.technicianId)?.push(row);
  }

  /** A technician of the workspace by id — the active team from the context, anyone else read once. */
  async _person(ctx, technicianId) {
    const id = Number(technicianId);
    if (!isPositiveId(id)) return null;
    if (ctx.techById.has(id)) return ctx.techById.get(id);
    const row = await soft(() => prisma.technician.findFirst({ where: { id, workspaceId: ctx.workspaceId }, select: TECH_SELECT }), null);
    ctx.techById.set(id, row);
    if (row) await this._loadLeaves(ctx, [id]);
    return row;
  }

  /**
   * rules.atWork() for a person at an instant, with the workspace's business days and their leave.
   * `minShiftLeftMinutes` (assign and raise layers, QA 12-17): a shift ending sooner is not at work;
   * someone with no end time of their own ends with the workspace's business hours of that day.
   */
  _state(ctx, tech, at = ctx.now, graceMinutes = 0, minShiftLeftMinutes = 0) {
    if (!tech) return away('unknown');
    if (!tech.isActive && !tech.assignableOnly) return away('inactive');
    return atWork(tech, at, {
      leaves: ctx.leavesByTech.get(tech.id) || [],
      isBusinessDay: ctx.isBusinessDay,
      graceMinutes,
      leaveTimezone: ctx.timezone,
      // QA 12-21: a start in another zone is also told on the workspace's clock.
      displayTimezone: ctx.timezone,
      minShiftLeftMinutes,
      shiftEndFallback: ctx.calendar?.byDay ? (_dateStr, dayOfWeek) => ctx.calendar.byDay.get(dayOfWeek)?.endTime || null : null,
    });
  }

  /** The layer-1/2 "minutes of shift left" of the settings (0 = off). */
  _minShiftLeft(settings) {
    const n = Number(settings?.assignMinShiftLeftMinutes);
    return Number.isInteger(n) && n > 0 ? n : 0;
  }

  /** The same definition of "open" as the workload counts of the AI's candidate list. */
  async _openStatuses(workspaceId) {
    const { openWorkloadStatuses } = await import('../assignmentTools.js');
    return openWorkloadStatuses(workspaceId);
  }

  /** Names our own writes carry in FreshService (the API key's owner) — lower case. */
  async _serviceAccounts(ctx) {
    if (ctx.serviceAccounts) return ctx.serviceAccounts;
    const names = await soft(async () => {
      const { default: settingsRepository } = await import('../settingsRepository.js');
      return settingsRepository.getServiceAccountNames();
    }, []);
    ctx.serviceAccounts = new Set((Array.isArray(names) ? names : []).map(lc).filter(Boolean));
    return ctx.serviceAccounts;
  }

  async _isOurs(ctx) {
    const accounts = await this._serviceAccounts(ctx);
    return (name) => {
      const n = lc(name);
      return n.startsWith('ticket pulse') || accounts.has(n);
    };
  }

  _inScopeWhere(ctx) {
    return {
      workspaceId: ctx.workspaceId,
      status: { in: ctx.openStatuses },
      priority: { in: ctx.scope },
      assignedTechId: { not: null },
      parkedUntil: null,
    };
  }

  // ---- baseline --------------------------------------------------------------

  /**
   * No flood on switch-on: every ticket in scope right now gets a stopped
   * clock ("seen, nothing to do"), then the settings row is stamped. A clock
   * that is already running in the current mode is left alone.
   */
  async _baseline(ctx) {
    const { now } = ctx;
    let total = 0;
    if (ctx.scope.length) {
      let cursor = 0;
      for (let page = 0; page < MAX_BASELINE_PAGES; page++) {
        const tickets = await prisma.ticket.findMany({
          where: { ...this._inScopeWhere(ctx), id: { gt: cursor } },
          select: { id: true, assignedTechId: true },
          orderBy: { id: 'asc' },
          take: TICKET_BATCH,
        });
        if (!tickets.length) break;
        const ids = tickets.map((t) => t.id);
        await prisma.urgentResponseClock.deleteMany({ where: { ticketId: { in: ids }, NOT: { state: { in: ACTIVE_STATES }, shadow: ctx.shadow } } });
        await prisma.urgentResponseClock.createMany({
          data: tickets.map((t) => ({
            ticketId: t.id, workspaceId: ctx.workspaceId, ownerTechnicianId: t.assignedTechId, state: 'stopped', startedAt: now, stoppedAt: now, stopReason: 'baseline', shadow: ctx.shadow,
          })),
          skipDuplicates: true,
        });
        total += tickets.length;
        cursor = ids[ids.length - 1];
        if (tickets.length < TICKET_BATCH) break;
      }
    }
    await prisma.urgentResponseSettings.updateMany({ where: { workspaceId: ctx.workspaceId, baselinedAt: null }, data: { baselinedAt: now } });
    logger.info(`Urgent response: baseline for workspace ${ctx.workspaceId}: ${total} ticket(s) already in scope left alone`);
    return total;
  }

  /**
   * A stopped clock is a marker: "seen, nothing more to do while it stays like
   * this". Once its ticket leaves scope (closed, priority lowered, parked,
   * unassigned) the marker goes, so coming back into scope is a new cycle even
   * with the same owner. Bounded; the newest markers first.
   */
  async _forgetLeft(ctx) {
    const markers = await soft(() => prisma.urgentResponseClock.findMany({
      where: { workspaceId: ctx.workspaceId, state: 'stopped' },
      select: { ticketId: true },
      orderBy: { updatedAt: 'desc' },
      take: MAX_MARKERS_PER_SWEEP,
    }), []);
    if (!markers.length) return 0;
    const ids = markers.map((m) => m.ticketId);
    const still = await prisma.ticket.findMany({ where: { ...this._inScopeWhere(ctx), id: { in: ids } }, select: { id: true }, take: ids.length });
    const keep = new Set(still.map((t) => t.id));
    const gone = ids.filter((id) => !keep.has(id));
    if (!gone.length) return 0;
    const { count } = await prisma.urgentResponseClock.deleteMany({ where: { ticketId: { in: gone }, workspaceId: ctx.workspaceId, state: 'stopped' } });
    return count;
  }

  // ---- clock rows ------------------------------------------------------------

  /**
   * QA 12-21: one incident per ticket. A move restarts the owner's clock
   * (startedAt, moveAt) but not the incident: the team is told once, at "tell
   * after" minutes from the FIRST clock start, and a restart never tells them
   * again. Clocks written before the columns existed read their own start.
   */
  _incidentOf(clock) {
    if (!clock) return { incidentStartedAt: null, teamNotifiedAt: null };
    return {
      incidentStartedAt: clock.incidentStartedAt || clock.startedAt || null,
      teamNotifiedAt: clock.teamNotifiedAt || clock.notifiedAt || null,
    };
  }

  async _runningData(ctx, {
    ownerId, startedAt = ctx.now, moveCount = 0, chain = [], incidentStartedAt = null, teamNotifiedAt = null,
  }) {
    const { clockNotifyMinutes, clockMoveMinutes } = ctx.settings;
    const opts = { workspaceId: ctx.workspaceId, calendar: ctx.calendar };
    const incident = incidentStartedAt || startedAt;
    return {
      ownerTechnicianId: ownerId,
      state: 'running',
      startedAt,
      // Already told in this incident: no second notice (the new owner gets their own assignment alert).
      notifyAt: teamNotifiedAt ? null : await businessCalendarService.addBusinessMinutes(incident, clockNotifyMinutes, opts),
      moveAt: await businessCalendarService.addBusinessMinutes(startedAt, clockMoveMinutes, opts),
      notifiedAt: teamNotifiedAt,
      incidentStartedAt: incident,
      teamNotifiedAt,
      pausedUntil: null,
      moveCount,
      chainTechnicianIds: chain,
      stoppedAt: null,
      stopReason: null,
      shadow: ctx.shadow,
    };
  }

  _waitingData(ctx, {
    ownerId, startedAt = ctx.now, notifyAt = null, moveAt = null, notifiedAt = null, moveCount = 0, chain = [], incidentStartedAt = null, teamNotifiedAt = null,
  }) {
    return {
      ownerTechnicianId: ownerId,
      state: 'waiting',
      startedAt,
      notifyAt,
      moveAt,
      notifiedAt: notifiedAt || teamNotifiedAt,
      incidentStartedAt: incidentStartedAt || startedAt,
      teamNotifiedAt: teamNotifiedAt || notifiedAt,
      pausedUntil: null,
      moveCount,
      chainTechnicianIds: chain,
      stoppedAt: null,
      stopReason: null,
      shadow: ctx.shadow,
    };
  }

  _stoppedData(ctx, {
    ownerId, reason, startedAt = ctx.now, moveCount = 0, chain = [], incidentStartedAt = null, teamNotifiedAt = null,
  }) {
    return {
      ownerTechnicianId: ownerId,
      state: 'stopped',
      startedAt,
      notifyAt: null,
      moveAt: null,
      notifiedAt: teamNotifiedAt,
      incidentStartedAt,
      teamNotifiedAt,
      pausedUntil: null,
      moveCount,
      chainTechnicianIds: chain,
      stoppedAt: ctx.now,
      stopReason: reason,
      shadow: ctx.shadow,
    };
  }

  /**
   * The clock after a new cycle or a move: running when layer 3 covers the
   * priority, else a stopped marker. `incident` carries the incident over a
   * move (omitted = a new incident starts now). `remindOnly`: no move deadline.
   */
  async _clockFor(ctx, ticket, {
    ownerId, moveCount = 0, chain = [], idleReason = 'baseline', incident = null, remindOnly = false,
  }) {
    const carried = incident || { incidentStartedAt: null, teamNotifiedAt: null };
    if (clockCovers(ctx.settings, ticket.priority)) {
      const data = await this._runningData(ctx, { ownerId, moveCount, chain, ...carried });
      return remindOnly ? { ...data, moveAt: null } : data;
    }
    return this._stoppedData(ctx, { ownerId, reason: idleReason, moveCount, chain, ...carried });
  }

  async _setClock(ctx, ticketId, data) {
    return prisma.urgentResponseClock.upsert({
      where: { ticketId },
      create: { ticketId, workspaceId: ctx.workspaceId, ...data },
      update: data,
    });
  }

  /** Guarded step on an active clock: true when this pass owns it. */
  async _claim(clock, data, extraWhere = {}) {
    const { count } = await prisma.urgentResponseClock.updateMany({
      where: { ticketId: clock.ticketId, state: clock.state, startedAt: clock.startedAt, ...extraWhere },
      data,
    });
    return count > 0;
  }

  // ---- the log ---------------------------------------------------------------

  /**
   * One action: the log row, the ticket activity (live rows about a ticket)
   * and a log line. Returns the row, 'duplicate' when the dedupe key already
   * exists (the action was done before a restart), null when it could not be
   * written. Never throws.
   */
  async _record(ctx, {
    ticket = null, layer, action, from = null, to = null, sentence, details = null, dedupeKey = null, priority = null, shadow = ctx.shadow, undoOfId = null,
  }) {
    const meta = { ticketId: ticket?.id ?? null, workspaceId: ctx.workspaceId, layer, action, shadow };
    let row;
    try {
      row = await prisma.urgentResponseAction.create({
        data: {
          workspaceId: ctx.workspaceId,
          ticketId: ticket?.id ?? null,
          layer,
          action,
          shadow,
          priority: priority ?? ticket?.priority ?? null,
          fromTechnicianId: from?.id ?? null,
          toTechnicianId: to?.id ?? null,
          fromName: from?.name ?? null,
          toName: to?.name ?? null,
          sentence,
          ...(details ? { details } : {}),
          dedupeKey,
          ...(undoOfId ? { undoOfId } : {}),
        },
      });
    } catch (err) {
      if (err?.code === 'P2002') return 'duplicate';
      logger.warn('Urgent response: writing the log row failed', { ...meta, error: err.message });
      return null;
    }
    if (action === 'failed') logger.warn(`Urgent response: ${sentence}`, meta);
    else logger.info(`Urgent response: ${sentence}`, meta);
    if (!shadow && ticket?.id) {
      await ticketActivityRepository.create({
        ticketId: ticket.id,
        activityType: 'urgent_response',
        performedBy: 'Ticket Pulse',
        performedAt: ctx.now,
        details: { sentence, layer, action, fromTechId: from?.id ?? null, toTechId: to?.id ?? null },
      }).catch(() => {});
    }
    return row;
  }

  /** The engine's notifier, imported lazily (it pulls in Teams, mail and Twilio; tests replace this loader). */
  async _notifier() {
    const { default: notifier } = await import('./notifier.js');
    return notifier;
  }

  /** Tell technicians on the workspace's channels. Shadow tells nobody. Never throws. */
  async _tell(ctx, {
    technicianIds, title, lines, ticket = null, refKey, ackFor = null,
  }) {
    if (ctx.shadow) return null;
    const ids = uniq((technicianIds || []).filter(isPositiveId));
    if (!ids.length) return null;
    try {
      const notifier = await this._notifier();
      // QA 12-21: the owner's copy carries "I'm on it" while the clock can be stopped that way.
      const ack = this._ackLink(ctx, ticket, ackFor);
      return await notifier.tellPeople({
        workspaceId: ctx.workspaceId, technicianIds: ids, title, lines, ticket, refKey, channels: [...ctx.settings.notifyChannels], link: null, ...(ack ? { ack } : {}),
      });
    } catch (err) {
      logger.warn(`Urgent response: notice failed (${refKey}): ${err.message}`);
      return null;
    }
  }

  /**
   * The "I'm on it" link for the owner, or null: Live only, the setting on,
   * the ticket covered by the clock (that is what it stops).
   * @returns {{ technicianId: number, url: string } | null}
   */
  _ackLink(ctx, ticket, technicianId) {
    if (ctx.shadow || !isPositiveId(Number(technicianId)) || !ticket?.id) return null;
    if (!ctx.settings || ctx.settings.ackEnabled === false || !Array.isArray(ctx.settings.clockPriorities)) return null;
    if (!clockCovers(ctx.settings, Number(ticket.priority))) return null;
    // One link per channel (review round 1): e-mail and Teams links need the owner signed in.
    const url = ackUrl(ticket.id, Number(technicianId), { now: ctx.now, channel: 'email' });
    const teamsUrl = ackUrl(ticket.id, Number(technicianId), { now: ctx.now, channel: 'teams' });
    return url ? { technicianId: Number(technicianId), url, teamsUrl: teamsUrl || url } : null;
  }

  /**
   * " I'm on it: <link>" for a text to the owner, or ''. A text link works
   * without signing in, so it expires at the next deadline (`deadlines`, else
   * the move minutes from now), never later than an hour.
   */
  _ackSmsLine(ctx, ticket, technicianId, { deadlines = [] } = {}) {
    if (!this._ackLink(ctx, ticket, technicianId)) return '';
    // Review round 2: no real deadline (an on-call text: the clock is not set yet) = the 60-minute cap.
    const expiresAt = smsExpiry({ now: ctx.now, deadlines });
    const url = ackUrl(ticket.id, Number(technicianId), { now: ctx.now, channel: 'sms', expiresAt });
    return url ? ` I'm on it: ${url}` : '';
  }

  _subjectLine(ticket) {
    const subject = String(ticket.subject || '').trim().slice(0, 140);
    return subject ? `${ticketDisplayRef(ticket)}: ${subject}` : ticketDisplayRef(ticket);
  }

  /** Who is told when a ticket sits untouched: the people at work (with the owner), its group, or the named people. */
  async _audience(ctx, ticket) {
    const { settings } = ctx;
    if (settings.notifyAudience === 'named' && settings.notifyTechnicianIds.length) return [...settings.notifyTechnicianIds];
    if (settings.notifyAudience === 'group') {
      const members = await this._groupMembers(ctx, ticket);
      if (members.length) return members;
    }
    const onShift = ctx.technicians.filter((t) => this._state(ctx, t).atWork).map((t) => t.id);
    return uniq([...onShift, ...(ticket.assignedTechId ? [ticket.assignedTechId] : [])]);
  }

  /**
   * The ticket's group as a row of `groups` ({ id, name }), or null: the
   * internal group, else the FreshService group by its FreshService id.
   * Read once per pass and group.
   */
  async _ticketGroup(ctx, ticket) {
    if (!ticket) return null;
    const internal = Number(ticket.internalGroupId) || null;
    const fs = !internal && ticket.groupId !== null && ticket.groupId !== undefined ? String(ticket.groupId) : null;
    if (!internal && !fs) return null;
    const key = internal ? `i:${internal}` : `f:${fs}`;
    if (!ctx.groupCache) ctx.groupCache = new Map();
    if (ctx.groupCache.has(key)) return ctx.groupCache.get(key);
    const row = await soft(() => prisma.group.findFirst({
      where: internal ? { id: internal, workspaceId: ctx.workspaceId } : { workspaceId: ctx.workspaceId, freshserviceId: BigInt(fs) },
      select: { id: true, name: true },
    }), null);
    // The internal group id is a foreign key: it stands even when its name could not be read.
    const group = row?.id ? { id: row.id, name: row.name || null } : (internal ? { id: internal, name: null } : null);
    ctx.groupCache.set(key, group);
    return group;
  }

  async _groupMembers(ctx, ticket) {
    const groupId = (await this._ticketGroup(ctx, ticket))?.id || null;
    if (!groupId) return [];
    const rows = await soft(() => prisma.groupMember.findMany({ where: { groupId, workspaceId: ctx.workspaceId }, select: { technicianId: true }, take: 200 }), []);
    return uniq(rows.map((r) => r.technicianId));
  }

  /**
   * The workspace coordinators in force for this pass ({ technicianIds, mode }):
   * the saved list, else the single coordinator of the settings row. Read once.
   */
  async _workspaceCoordinators(ctx) {
    if (!ctx.workspaceCoordinators) {
      ctx.workspaceCoordinators = await soft(
        () => workspaceCoordinatorService.getEffective(ctx.workspaceId, { legacyId: ctx.settings.coordinatorTechnicianId ?? null }),
        null,
      ) || { technicianIds: ctx.settings.coordinatorTechnicianId ? [ctx.settings.coordinatorTechnicianId] : [], mode: 'first_available' };
    }
    return ctx.workspaceCoordinators;
  }

  /**
   * "The coordinator" for this ticket (groupCoordinatorService): its group's
   * coordinator if at work, else the group's backup if at work, else the
   * workspace coordinators (the first at work owns it; mode 'all' tells every
   * one of them), else nobody. "At work" is this engine's own rule.
   * @returns {{ person: object|null, notify: number[], notifyPeople: object[], technicianId, name, source, reason,
   *   awayNote, ownerAway, mode, groupId, groupName }}
   *   `person` is the owner; `notify` who is told (the owner first), `notifyPeople` their rows.
   */
  async _coordinatorFor(ctx, ticket) {
    const group = await this._ticketGroup(ctx, ticket);
    if (group && !ctx.groupCoordinators) ctx.groupCoordinators = await groupCoordinatorService.getAll(ctx.workspaceId);
    const result = await groupCoordinatorService.resolveCoordinator({
      workspaceId: ctx.workspaceId,
      groupId: group?.id ?? null,
      group,
      entries: ctx.groupCoordinators || {},
      at: ctx.now,
      personOf: (id) => this._person(ctx, id),
      stateOf: (person) => this._state(ctx, person),
      workspaceCoordinators: await this._workspaceCoordinators(ctx),
    });
    const person = result.technicianId ? await this._person(ctx, result.technicianId) : null;
    const ids = person ? uniq([person.id, ...(Array.isArray(result.notify) ? result.notify : [])].filter(isPositiveId)) : [];
    const notifyPeople = [];
    for (const id of ids) {
      const row = id === person.id ? person : await this._person(ctx, id);
      if (row && row.isActive !== false) notifyPeople.push(row);
    }
    return { ...result, person, notify: notifyPeople.map((p) => p.id), notifyPeople };
  }

  /**
   * A coordinator who gave this ticket back is passed over while another
   * workspace coordinator is at work (24 Dec 2026). With no other one it still
   * goes to them: somebody has to decide.
   */
  async _coordinatorNotGivingBack(ctx, ticket, resolved) {
    if (!resolved.person) return resolved;
    const gaveBack = await this._handedBackBy(ctx, ticket);
    if (!gaveBack.has(resolved.person.id)) return resolved;
    const list = await this._workspaceCoordinators(ctx);
    for (const id of list.technicianIds || []) {
      if (gaveBack.has(id)) continue;
      const person = await this._person(ctx, id);
      if (!person?.isActive || !this._state(ctx, person).atWork) continue;
      return {
        ...resolved, person, notifyPeople: list.mode === 'all' ? resolved.notifyPeople : [person], source: 'workspace', groupName: null, awayNote: null, ownerAway: false, mode: list.mode,
        reason: `${resolved.person.name} handed it back (passed over)`,
      };
    }
    return resolved;
  }

  /**
   * Who is told when nobody is at work: the named contact, else the ticket's
   * coordinator (every workspace coordinator in mode 'all'), else nobody.
   * @returns {{ person: object|null, people: object[] }} `person` the first one told.
   */
  async _nobodyContacts(ctx, ticket = null) {
    if (ctx.settings.nobodyContactTechnicianId) {
      const person = await this._person(ctx, ctx.settings.nobodyContactTechnicianId);
      return { person, people: person ? [person] : [] };
    }
    const coordinator = await this._coordinatorFor(ctx, ticket);
    if (!coordinator.person) return { person: null, people: [] };
    return { person: coordinator.person, people: coordinator.notifyPeople.length ? coordinator.notifyPeople : [coordinator.person] };
  }

  /** The first person told when nobody is at work (see _nobodyContacts). */
  async _nobodyContact(ctx, ticket = null) {
    return (await this._nobodyContacts(ctx, ticket)).person;
  }

  // ---- who assigned it, and has anybody touched it ---------------------------

  /**
   * Was the current owner assigned by a person? The pipeline's own run wins
   * (FreshService reports its write-back under the API key owner's name), then
   * the open assignment episode, then the flags on the ticket. Unknown counts
   * as by hand: telling is the careful choice.
   */
  async _assignedByHand(ctx, ticket) {
    const isOurs = await this._isOurs(ctx);
    const run = await soft(() => prisma.assignmentPipelineRun.findFirst({
      where: { ticketId: ticket.id, workspaceId: ctx.workspaceId },
      orderBy: { id: 'desc' },
      select: { decision: true, assignedTechId: true },
    }), null);
    // 24 Dec 2026: unless a person has since assigned that same agent; then the episode decides.
    if (run?.decision === 'auto_assigned' && run.assignedTechId === ticket.assignedTechId && !(await this._handAssignment(ctx, ticket))) return false;

    const episode = await soft(() => prisma.ticketAssignmentEpisode.findFirst({
      where: { ticketId: ticket.id, endedAt: null },
      orderBy: { startedAt: 'desc' },
      select: { technicianId: true, startMethod: true, startAssignedByName: true },
    }), null);
    if (episode && episode.technicianId === ticket.assignedTechId) {
      if (episode.startMethod === 'workflow_assigned') return false;
      if (HAND_METHODS.includes(episode.startMethod)) return episode.startMethod === 'self_picked' || !isOurs(episode.startAssignedByName);
    }
    if (ticket.isSelfPicked) return true;
    if (ticket.assignedBy && isOurs(ticket.assignedBy)) return false;
    return true;
  }

  /** The newest assignment, when a person made it and it names the current owner; else null. */
  async _handAssignment(ctx, ticket) {
    if (!ticket?.id || !ticket.assignedTechId) return null;
    const isOurs = await this._isOurs(ctx);
    const latest = await soft(() => prisma.ticketActivity.findFirst({
      where: { ticketId: ticket.id, activityType: { in: ASSIGN_ACTIVITY_TYPES } },
      select: { performedBy: true, performedAt: true, details: true },
      orderBy: { performedAt: 'desc' },
    }), null);
    const d = latest?.details || {};
    if (Number(d.toTechId) !== ticket.assignedTechId) return null;
    return ['human', 'personal_key'].includes(d.actorKind) && !isOurs(latest.performedBy) ? latest : null;
  }

  /**
   * Did a person move it from one agent to another (24 Dec 2026)? Then their
   * choice stands: the clock only reminds, it does not move the ticket on.
   * Hand-assigned tickets set to "move" (raiseManualAction) keep moving.
   */
  async _passedOnByHand(ctx, ticket) {
    if (ctx.settings.raiseManualAction !== 'notify') return false;
    const latest = await this._handAssignment(ctx, ticket);
    return isPositiveId(Number(latest?.details?.fromTechId)) && Number(latest.details.fromTechId) !== ticket.assignedTechId;
  }

  /**
   * Has any agent done anything on the ticket since `since`? A reply, a note,
   * a forward, a status or field change by a person. Nothing the requester or
   * the system does counts, and none of our own writes.
   * @returns {{ touched: boolean, kind?: string, by?: string|null, at?: Date }}
   */
  async _touchedSince(ctx, ticket, since) {
    const isOurs = await this._isOurs(ctx);
    const activities = await soft(() => prisma.ticketActivity.findMany({
      where: { ticketId: ticket.id, performedAt: { gt: since } },
      select: { id: true, activityType: true, performedBy: true, performedAt: true, details: true },
      orderBy: { performedAt: 'asc' },
      take: 50,
    }), []);
    // A person through their personal API key (4.4.05) is a person too.
    const act = activities.find((a) => ['human', 'personal_key'].includes(a.details?.actorKind) && !isOurs(a.performedBy));
    if (act) return { touched: true, kind: act.activityType, by: act.performedBy || null, at: act.performedAt };

    const entries = await soft(() => prisma.ticketThreadEntry.findMany({
      where: { ticketId: ticket.id, occurredAt: { gt: since } },
      select: {
        id: true, source: true, eventType: true, authorType: true, incoming: true, actorName: true, actorEmail: true, bodyText: true, content: true, occurredAt: true,
      },
      orderBy: { occurredAt: 'asc' },
      take: 50,
    }), []);
    if (!entries.length) return { touched: false };
    const { countsAsRealActivity } = await import('../ticketThreadRepository.js');
    const requester = { name: lc(ticket.requester?.name), email: lc(ticket.requester?.email) };
    const entry = entries.find((e) => threadEntryIsTouch(e, { isOurs, requester, countsAsRealActivity }));
    return entry ? { touched: true, kind: entry.eventType, by: entry.actorName || null, at: entry.occurredAt } : { touched: false };
  }

  // ---- picking and moving ----------------------------------------------------

  /**
   * The next owner, in the fixed order: at work, has the skill (subcategory,
   * then category), fewest open tickets, least recently given a ticket.
   * FreshService tickets can only go to people with a FreshService seat.
   * @param {{ exclude?: number[], now?: Date, graceMinutes?: number, minShiftLeftMinutes?: number, ctx?: object }} opts
   *   `graceMinutes`: "starts within N minutes" counts as at work (layer 1 only).
   *   `minShiftLeftMinutes`: at work only with at least this much shift left (layers 1 and 2, QA 12-17).
   * @returns {{ chosen: object|null, ranked: object[], considered: object[], shortShift: object[] }}
   *   `ranked` = the people at work, best first (the move falls back down this list);
   *   `considered` = everyone looked at, with `why`;
   *   `shortShift` = the people passed over only because their shift ends too soon ({ id, name, minutes }, best first);
   *   `handedBack` = the people passed over because they gave this ticket back or passed it on ({ id, name, at, atWork }).
   */
  async pickResponder(workspaceId, ticket, {
    exclude = [], now = new Date(), graceMinutes = 0, minShiftLeftMinutes = 0, ctx = null,
  } = {}) {
    const c = ctx || await this._context(workspaceId, now);
    const gaveBack = await this._handedBackBy(c, ticket);
    const handedBack = c.technicians
      .filter((t) => t.isActive && gaveBack.has(t.id) && t.id !== ticket.assignedTechId)
      .map((t) => ({ id: t.id, name: t.name, at: gaveBack.get(t.id) || null, atWork: this._state(c, t, now, graceMinutes).atWork === true }));
    const skip = new Set([...(exclude || []).map(Number), ...gaveBack.keys()]);
    const fsBorn = ticket.origin !== 'ticketpulse';
    const team = c.technicians.filter((t) => t.isActive && !skip.has(t.id) && (!fsBorn || (t.freshserviceId && t.origin !== 'local')));
    if (!team.length) return { chosen: null, ranked: [], considered: [], shortShift: [], handedBack };
    const ids = team.map((t) => t.id);

    const categoryIds = [ticket.internalSubcategoryId, ticket.internalCategoryId].map(Number).filter(isPositiveId);
    const skills = categoryIds.length ? await soft(() => prisma.technicianCompetency.findMany({
      where: { technicianId: { in: ids }, competencyCategoryId: { in: categoryIds } },
      select: { technicianId: true, competencyCategoryId: true },
      take: 2000,
    }), []) : [];
    const names = categoryIds.length ? await soft(() => prisma.competencyCategory.findMany({
      where: { id: { in: categoryIds } },
      select: { id: true, name: true },
      take: categoryIds.length,
    }), []) : [];
    const nameById = new Map(names.map((n) => [n.id, n.name]));
    const skillOf = (id) => {
      const mine = skills.filter((s) => s.technicianId === id).map((s) => s.competencyCategoryId);
      if (ticket.internalSubcategoryId && mine.includes(Number(ticket.internalSubcategoryId))) return { skill: 'exact', skillName: nameById.get(Number(ticket.internalSubcategoryId)) || null };
      if (ticket.internalCategoryId && mine.includes(Number(ticket.internalCategoryId))) return { skill: 'category', skillName: nameById.get(Number(ticket.internalCategoryId)) || null };
      return { skill: 'none', skillName: null };
    };

    const openStatuses = c.openStatuses || (c.openStatuses = await this._openStatuses(c.workspaceId));
    const open = await soft(() => prisma.ticket.groupBy({
      by: ['assignedTechId'],
      where: { workspaceId: c.workspaceId, assignedTechId: { in: ids }, status: { in: openStatuses } },
      _count: { _all: true },
    }), []);
    const last = await soft(() => prisma.ticket.groupBy({
      by: ['assignedTechId'],
      where: { workspaceId: c.workspaceId, assignedTechId: { in: ids }, assignedAt: { gte: new Date(now.getTime() - 90 * DAY_MS) } },
      _max: { assignedAt: true },
    }), []);
    const openBy = new Map(open.map((g) => [g.assignedTechId, g._count?._all ?? 0]));
    const lastBy = new Map(last.map((g) => [g.assignedTechId, g._max?.assignedAt || null]));

    const considered = rankResponders(team.map((t) => {
      const state = this._state(c, t, now, graceMinutes, minShiftLeftMinutes);
      return {
        id: t.id,
        name: t.name,
        atWork: state.atWork,
        awayReason: state.atWork ? null : state.reason,
        ...(state.shiftLeftMinutes !== undefined ? { shiftLeftMinutes: state.shiftLeftMinutes } : {}),
        ...skillOf(t.id),
        openTickets: openBy.get(t.id) || 0,
        lastAssignedAt: lastBy.get(t.id) || null,
      };
    }));
    const ranked = considered.filter((p) => p.atWork);
    const shortShift = considered
      .filter((p) => !p.atWork && p.awayReason === 'shift_ending')
      .map((p) => ({ id: p.id, name: p.name, minutes: p.shiftLeftMinutes ?? 0 }));
    return { chosen: ranked[0] || null, ranked, considered, shortShift, handedBack };
  }

  /**
   * Who gave this ticket back or passed it on themselves, and when last (24 Dec
   * 2026): the rule does not send it to them again. Someone else taking it off
   * a person does not count. The hand-back list, plus the assignment history
   * for a change made without a reason (the API, a macro). Unreadable = nobody.
   * @returns {Promise<Map<number, Date|null>>}
   */
  async _handedBackBy(ctx, ticket) {
    const out = new Map();
    if (!isPositiveId(Number(ticket?.id))) return out;
    const add = (id, when) => {
      const at = when ? new Date(when) : null;
      const known = out.get(id);
      if (!out.has(id) || (at && (!known || at > known))) out.set(id, at);
    };
    const rows = await soft(() => prisma.ticketHandBack.findMany({
      where: { ticketId: Number(ticket.id), workspaceId: ctx.workspaceId, selfHandBack: true, technicianId: { not: null } },
      select: { technicianId: true, createdAt: true },
      take: 100,
    }), []);
    for (const r of rows || []) add(Number(r.technicianId), r.createdAt);
    const acts = await soft(() => prisma.ticketActivity.findMany({
      where: { ticketId: Number(ticket.id), activityType: { in: ASSIGN_ACTIVITY_TYPES } },
      select: { performedBy: true, performedAt: true, details: true },
      orderBy: { performedAt: 'desc' },
      take: 100,
    }), []);
    for (const a of acts || []) {
      const d = a.details || {};
      const from = Number(d.fromTechId);
      if (!isPositiveId(from) || from === Number(d.toTechId) || !['human', 'personal_key'].includes(d.actorKind)) continue;
      // Handing it over to another team is not giving it back (assignTicket writes this note).
      if (/^Unassigned — handed over to /.test(d.note || '')) continue;
      const person = ctx.technicians.find((t) => t.id === from);
      if (!person) continue;
      const self = d.actorEmail ? lc(d.actorEmail) === lc(person.email) : Boolean(a.performedBy) && lc(a.performedBy) === lc(person.name);
      if (self) add(from, a.performedAt);
    }
    return out;
  }

  /**
   * The on-call person is the last one there is: only a hand-back in the last
   * ON_CALL_HANDBACK_HOURS keeps a ticket from them, never one from days ago.
   */
  _onCallGaveItBack(handedBack, technicianId, now) {
    const hit = (handedBack || []).find((p) => p.id === technicianId);
    return Boolean(hit) && (!hit.at || now.getTime() - new Date(hit.at).getTime() < ON_CALL_HANDBACK_HOURS * 60 * MINUTE_MS);
  }

  /**
   * A waiting ticket whose on-call person was passed over for their own
   * hand-back: did that lapse in the last few minutes? Then they are paged now,
   * not left until morning. The short window also bounds the retries.
   */
  async _onCallFreeAgain(ctx, handedBack) {
    if (ctx.settings.nobodyMode !== 'on_call') return false;
    const lapsed = (handedBack || []).filter((p) => {
      const over = p.at ? ctx.now.getTime() - new Date(p.at).getTime() - ON_CALL_HANDBACK_HOURS * 60 * MINUTE_MS : -1;
      return over >= 0 && over < 15 * MINUTE_MS;
    });
    if (!lapsed.length) return false;
    const current = await soft(() => onCallService.current(ctx.workspaceId, ctx.now), null);
    return lapsed.some((p) => p.id === current?.technician?.id);
  }

  /**
   * Reassign, origin-aware exactly like a workflow's assign step: a Ticket
   * Pulse ticket directly, a FreshService ticket through the confirmed
   * write-back. Throws when the write is refused (group membership, FS busy…).
   */
  async moveTicket(ticket, toTech, {
    allowAssignableOnly = false, assignableOnlyFact = false, undo = false, onlyIfUnassigned = false,
  } = {}) {
    // QA 12-18 #4: a family parent stays with the Comings & Goings owner; the
    // rule never moves it away (an undo restores a fact, so it may).
    if (!undo) {
      const { blocksAutomaticMove } = await import('../familyParentGuard.js');
      const family = await blocksAutomaticMove(ticket.id, ticket.workspaceId, toTech?.id ?? null);
      if (family) throw new Error('Family tickets stay with the Comings & Goings owner');
    }
    const { default: ticketService } = await import('../ticketService.js');
    // The undo restores a fact: it may put a family parent back where it was.
    const options = {
      allowAssignableOnly,
      ...(assignableOnlyFact ? { assignableOnlyFact: true } : {}),
      ...(undo ? { familyOwnerBypass: true } : {}),
      // QA 12-21 review: one conditional write — a ticket somebody took meanwhile stays with them.
      ...(onlyIfUnassigned ? { onlyIfUnassigned: true } : {}),
    };
    if (ticket.origin === 'ticketpulse') {
      const res = await ticketService.assignTicket(ticket.id, ticket.workspaceId, toTech.id, { ...ACTOR }, options);
      return { via: 'ticketpulse', raced: res?.raced === true };
    }
    const res = await ticketService.updateFsTicket(ticket.id, ticket.workspaceId, { assignedTechId: toTech.id }, { ...ACTOR }, options);
    return { via: 'freshservice_writeback', raced: res?.raced === true };
  }

  /** Try the people at work, best first, at most three. */
  async _moveWithFallback(ticket, ranked) {
    const attempts = [];
    for (const candidate of ranked.slice(0, MAX_MOVE_ATTEMPTS)) {
      try {
        const result = await this.moveTicket(ticket, candidate);
        return { moved: candidate, via: result.via, attempts };
      } catch (err) {
        attempts.push({ technicianId: candidate.id, name: candidate.name, error: String(err.message || err).slice(0, 300) });
        logger.warn('Urgent response: move failed, trying the next person', { ticketId: ticket.id, workspaceId: ticket.workspaceId, toTechId: candidate.id, error: err.message });
      }
    }
    return { moved: null, attempts };
  }

  /**
   * Move a ticket to the best person at work (the clock row is already
   * claimed by the caller). Shadow logs "would have moved" and ends the clock.
   */
  async _move(ctx, ticket, {
    layer, owner, ownerState, pick, moveCount = 0, chain = [], startedAt = ctx.now, minutes = null, becameAt = null, out, incident = null,
  }) {
    const from = who(ticket.assignedTechId, nameOf(owner, ticket.assignedTechId));
    // The layer is part of the key: a raise move and the first clock move of the new owner share a start instant.
    const key = `${layer}:${ticket.id}:${new Date(startedAt).toISOString()}:moved`;
    const words = (to) => sentenceFor('moved', {
      shadow: ctx.shadow,
      layer,
      priority: ticket.priority,
      from: from.name,
      to: to.name,
      reason: awayPhrase(from.name, ownerState),
      becameAt,
      toWhy: responderPhrase(to.name, to),
      why: to.why,
      minutes,
    });
    const considered = pick.considered.slice(0, 10).map((p) => ({ id: p.id, name: p.name, why: p.why }));

    if (ctx.shadow) {
      const to = pick.chosen;
      await this._record(ctx, {
        ticket, layer, action: 'moved', from, to: who(to.id, to.name), sentence: words(to), details: { why: to.why, considered }, dedupeKey: key,
      });
      // QA 12-21 review: a Shadow clock ends at its first "would have moved". When the
      // move comes before the tell, log the team notice the incident would still have
      // sent (once), so Shadow shows the same notices Live would.
      const notice = incident || { incidentStartedAt: startedAt, teamNotifiedAt: null };
      const tellLater = layer === 'clock' && !notice.teamNotifiedAt && Number(ctx.settings?.clockNotifyMinutes) > Number(ctx.settings?.clockMoveMinutes);
      if (tellLater) {
        const notifyAt = await businessCalendarService.addBusinessMinutes(notice.incidentStartedAt || startedAt, ctx.settings.clockNotifyMinutes, { workspaceId: ctx.workspaceId, calendar: ctx.calendar });
        await this._record(ctx, {
          ticket,
          layer: 'clock',
          action: 'team_told',
          from: who(to.id, to.name),
          sentence: sentenceFor('team_told', { shadow: true, priority: ticket.priority, minutes: ctx.settings.clockNotifyMinutes }),
          details: { wouldBeAt: notifyAt, afterMove: true, incidentStartedAt: notice.incidentStartedAt || startedAt },
          dedupeKey: `clock:${ticket.id}:${new Date(notice.incidentStartedAt || startedAt).toISOString()}:team_told`,
        });
      }
      await this._setClock(ctx, ticket.id, this._stoppedData(ctx, { ownerId: ticket.assignedTechId, reason: 'shadow_done', startedAt, moveCount, chain }));
      out.moved += 1;
      return { moved: false, shadow: true };
    }

    const result = await this._moveWithFallback(ticket, pick.ranked);
    if (!result.moved) {
      await this._failed(ctx, ticket, { layer, from, attempts: result.attempts, startedAt, moveCount, chain, out });
      return { moved: false };
    }
    const to = result.moved;
    const sentence = words(to);
    const row = await this._record(ctx, {
      ticket, layer, action: 'moved', from, to: who(to.id, to.name), sentence, details: { why: to.why, via: result.via, considered, failedAttempts: result.attempts }, dedupeKey: key,
    });
    await this._setClock(ctx, ticket.id, await this._clockFor(ctx, ticket, {
      ownerId: to.id, moveCount: moveCount + 1, chain: uniq([...chain, ticket.assignedTechId]), idleReason: 'moved', incident,
    }));
    out.moved += 1;
    await this._tell(ctx, {
      technicianIds: [from.id, to.id],
      title: `${priorityWord(ticket.priority)} ticket ${ticketDisplayRef(ticket)} moved to ${to.name}`,
      lines: [this._subjectLine(ticket), sentence],
      ticket,
      refKey: `urgent-moved:${ticket.id}:${row?.id || new Date(startedAt).getTime()}`,
      ackFor: to.id,
    });
    return { moved: true, to };
  }

  /** Nobody could take it: log, tell the coordinator, and stop trying (a person decides). */
  async _failed(ctx, ticket, { layer, from, to = null, attempts, startedAt = ctx.now, moveCount = 0, chain = [], out, keepClock = false }) {
    const error = attempts[attempts.length - 1]?.error || 'nobody could take it';
    const sentence = sentenceFor('failed', { from: from?.name, to: to?.name, error });
    const row = await this._record(ctx, {
      ticket, layer, action: 'failed', from, to, sentence, details: { attempts }, dedupeKey: `clock:${ticket.id}:${new Date(startedAt).toISOString()}:failed`,
    });
    if (!keepClock) await this._setClock(ctx, ticket.id, this._stoppedData(ctx, { ownerId: ticket.assignedTechId, reason: 'failed', startedAt, moveCount, chain }));
    if (out) out.failed += 1;
    if (row && row !== 'duplicate' && !ctx.shadow) {
      const coordinator = await this._coordinatorFor(ctx, ticket);
      if (!coordinator.person) return;
      logger.info(`Urgent response: telling the coordinator about a failed move: ${coordinator.reason}`, { ticketId: ticket.id, workspaceId: ctx.workspaceId, source: coordinator.source });
      await this._tell(ctx, {
        technicianIds: coordinator.notify.length ? coordinator.notify : [coordinator.person.id],
        title: `${priorityWord(ticket.priority)} ticket ${ticketDisplayRef(ticket)} could not be moved`,
        lines: [this._subjectLine(ticket), sentence, 'It stays where it is until somebody moves it by hand.'],
        ticket,
        refKey: `urgent-failed:${ticket.id}:${row.id}`,
      });
    }
  }

  /**
   * Nobody is at work. `on_call`: the on-call person gets it and a text (when
   * they are on leave without cover, or cannot be resolved, it is held).
   * `hold`: it stays with its owner, the contact is told, and the clock waits
   * — every sweep looks again until somebody is at work.
   */
  async _nobodyAtWork(ctx, ticket, {
    layer, owner, startedAt = ctx.now, notifyAt = null, moveAt = null, notifiedAt = null, moveCount = 0, chain = [], shortShift = [], handedBack = [], out, incident = null,
  }) {
    const { settings, now } = ctx;
    const from = who(ticket.assignedTechId, nameOf(owner, ticket.assignedTechId));
    // QA 12-17: who was passed over only because their shift was about to end (raise layer).
    const gaveBack = handedBack.filter((p) => p.atWork);
    const short = { ...(Array.isArray(shortShift) && shortShift.length ? { shortShift } : {}), ...(gaveBack.length ? { handedBack: gaveBack.map((p) => p.name) } : {}) };
    const shortDetails = {
      ...(short.shortShift ? { shortShift, minShiftLeftMinutes: this._minShiftLeft(settings) } : {}),
      ...(handedBack.length ? { handedBack: handedBack.map((p) => ({ id: p.id, name: p.name })) } : {}),
    };
    const iso = new Date(startedAt).toISOString();
    const carried = incident || { incidentStartedAt: startedAt, teamNotifiedAt: notifiedAt };
    const waiting = () => this._setClock(ctx, ticket.id, this._waitingData(ctx, {
      ownerId: ticket.assignedTechId, startedAt, notifyAt, moveAt, notifiedAt, moveCount, chain, ...carried,
    }));

    let onCall = null;
    if (settings.nobodyMode === 'on_call') {
      const current = await soft(() => onCallService.current(ctx.workspaceId, now), null);
      // Nor to the on-call person when they are the one who gave it back.
      if (current?.technician && !current.onLeaveNoCover && !this._onCallGaveItBack(handedBack, current.technician.id, now)) onCall = current.technician;
    }
    // The owner is the on-call person: it is already where this mode would put it.
    if (onCall && onCall.id === ticket.assignedTechId) {
      await waiting();
      return { outcome: 'waiting' };
    }

    if (onCall) {
      const to = who(onCall.id, onCall.name);
      const key = `clock:${ticket.id}:${iso}:on_call_assigned`;
      if (ctx.shadow) {
        await this._record(ctx, {
          ticket, layer, action: 'on_call_assigned', from, to, sentence: sentenceFor('on_call_assigned', { shadow: true, to: to.name, priority: ticket.priority, ...short }), dedupeKey: key,
          ...(Object.keys(shortDetails).length ? { details: shortDetails } : {}),
        });
        await this._setClock(ctx, ticket.id, this._stoppedData(ctx, { ownerId: ticket.assignedTechId, reason: 'shadow_done', startedAt, moveCount, chain }));
        out.moved += 1;
        return { outcome: 'on_call', shadow: true };
      }
      let moved = false;
      try {
        await this.moveTicket(ticket, onCall);
        moved = true;
      } catch (err) {
        // Recorded, then held like any other night nobody can take it.
        await this._failed(ctx, ticket, {
          layer, from, to, attempts: [{ technicianId: onCall.id, name: onCall.name, error: String(err.message || err).slice(0, 300) }], startedAt, out, keepClock: true,
        });
      }
      if (moved) {
        const notifier = await soft(() => this._notifier(), null);
        const ackText = this._ackSmsLine(ctx, ticket, onCall.id);
        const sms = notifier
          ? await notifier.textOnCall(onCall, `Ticket Pulse: ${priorityWord(ticket.priority)} ticket ${this._subjectLine(ticket)} is yours as the on-call person. ${nobodyAtWorkLine(shortShift, short.handedBack)}${ackText}`)
          : { sent: false, reason: 'send_failed' };
        const sentence = sentenceFor('on_call_assigned', { to: to.name, priority: ticket.priority, texted: sms?.sent === true, ...short });
        const row = await this._record(ctx, {
          ticket, layer, action: 'on_call_assigned', from, to, sentence, details: { sms: { sent: sms?.sent === true, reason: sms?.reason || null }, ...shortDetails }, dedupeKey: key,
        });
        await this._setClock(ctx, ticket.id, await this._clockFor(ctx, ticket, {
          ownerId: onCall.id, moveCount: moveCount + 1, chain: uniq([...chain, ticket.assignedTechId]), idleReason: 'moved', incident: carried,
        }));
        out.moved += 1;
        await this._tell(ctx, {
          technicianIds: [onCall.id, from.id],
          title: `${priorityWord(ticket.priority)} ticket ${ticketDisplayRef(ticket)} is with the on-call person, ${to.name}`,
          lines: [this._subjectLine(ticket), sentence],
          ticket,
          refKey: `urgent-on-call:${ticket.id}:${row?.id || iso}`,
          ackFor: onCall.id,
        });
        return { outcome: 'on_call' };
      }
    }

    // Hold: claim the clock first, so a restart finds it waiting and the dedupe key keeps the notice to one.
    await waiting();
    const { person: contact, people: contacts } = await this._nobodyContacts(ctx, ticket);
    const sentence = sentenceFor('held', {
      shadow: ctx.shadow, layer, priority: ticket.priority, from: from.name, contact: contacts.length ? contacts.map((p) => p.name) : null, nobodyTold: !contact, ...short,
    });
    const row = await this._record(ctx, {
      ticket,
      layer,
      action: 'held',
      from,
      sentence,
      details: { contactTechnicianId: contact?.id ?? null, ...(contacts.length > 1 ? { contactTechnicianIds: contacts.map((p) => p.id) } : {}), ...shortDetails },
      dedupeKey: `clock:${ticket.id}:${iso}:held`,
    });
    if (row && row !== 'duplicate') {
      out.held += 1;
      if (contact) {
        await this._tell(ctx, {
          technicianIds: contacts.map((p) => p.id),
          title: `${priorityWord(ticket.priority)} ticket ${ticketDisplayRef(ticket)}: nobody ${short.handedBack ? 'else ' : ''}is at work`,
          lines: [this._subjectLine(ticket), sentence, `It moves as soon as somebody ${short.handedBack ? 'else ' : ''}is at work.`],
          ticket,
          refKey: `urgent-held:${ticket.id}:${row.id}`,
        });
      }
    }
    return { outcome: 'hold' };
  }

  // ---- layer 2: a ticket enters scope ----------------------------------------

  /** Tickets in scope whose clock says a new cycle starts (see _isNewCycle). */
  async _discover(ctx, out) {
    if (!ctx.scope.length) return;
    const tickets = await prisma.ticket.findMany({
      where: this._inScopeWhere(ctx),
      select: TICKET_SELECT,
      // A priority or owner change touches updatedAt, so what just entered scope comes first.
      orderBy: { updatedAt: 'desc' },
      take: TICKET_BATCH,
    });
    if (!tickets.length) return;
    const ids = tickets.map((t) => t.id);
    const clocks = await prisma.urgentResponseClock.findMany({ where: { ticketId: { in: ids } }, take: ids.length });
    const byId = new Map(clocks.map((c) => [c.ticketId, c]));
    for (const ticket of tickets) {
      if (!this._isNewCycle(ticket, byId.get(ticket.id))) continue;
      try {
        await this._startCycle(ctx, ticket, out);
      } catch (err) {
        out.errors += 1;
        logger.warn('Urgent response: starting the clock failed', { ticketId: ticket.id, workspaceId: ctx.workspaceId, error: err.message });
      }
    }
  }

  /**
   * A new cycle: no clock yet, a different owner than the clock knows, or a
   * clock that stopped for a reason that has passed (priority lowered and
   * raised again, parked and woken, closed and reopened…).
   */
  _isNewCycle(ticket, clock) {
    if (!clock) return true;
    if (clock.ownerTechnicianId !== ticket.assignedTechId) return true;
    if (clock.state !== 'stopped') return false;
    return !NO_RESTART_REASONS.includes(clock.stopReason);
  }

  async _startCycle(ctx, ticket, out) {
    const { settings, now } = ctx;
    const ownerId = ticket.assignedTechId;
    const owner = await this._person(ctx, ownerId);
    // "Starts within the grace minutes" is at work for the owner in every layer.
    const ownerState = this._state(ctx, owner, now, settings.assignGraceMinutes);

    // QA 12-21 defect 2 (review round 1): the owner took it themselves. That is
    // a touch — the clock stops. Somebody else assigning it starts a fresh
    // incident below, with raiseManualAction and the away checks as before.
    // Review round 2: only while the owner is at work (or the raise layer does
    // not cover the priority) — taking it while away does not silence the rule.
    const selfCounts = ownerState.atWork || !raiseCovers(settings, ticket.priority);
    if (selfCounts && await this._selfAssignedRecently(ctx, ticket)) {
      await this._setClock(ctx, ticket.id, this._stoppedData(ctx, { ownerId, reason: 'touched' }));
      out.stopped += 1;
      return;
    }

    const remindOnly = await this._passedOnByHand(ctx, ticket);
    if (ownerState.atWork || !raiseCovers(settings, ticket.priority)) {
      const data = await this._clockFor(ctx, ticket, { ownerId, remindOnly });
      await this._setClock(ctx, ticket.id, data);
      if (data.state === 'running') out.started += 1;
      return;
    }

    const iso = now.toISOString();
    const from = who(ownerId, nameOf(owner, ownerId));
    const byHand = settings.raiseManualAction === 'notify' && await this._assignedByHand(ctx, ticket);
    if (byHand) {
      // Tell only: the ticket stays, the clock still applies.
      const data = await this._clockFor(ctx, ticket, { ownerId, remindOnly });
      await this._setClock(ctx, ticket.id, data);
      if (data.state === 'running') out.started += 1;
      const sentence = sentenceFor('told_owner_away', { shadow: ctx.shadow, priority: ticket.priority, from: from.name });
      const row = await this._record(ctx, {
        ticket, layer: 'raise', action: 'told_owner_away', from, sentence, details: { reason: awayPhrase(from.name, ownerState) }, dedupeKey: `clock:${ticket.id}:${iso}:told_owner_away`,
      });
      if (row && row !== 'duplicate') {
        out.told += 1;
        let audience = (await this._audience(ctx, ticket)).filter((id) => id !== ownerId);
        // Nobody else to tell (the night, a holiday): the contact for "nobody at work".
        if (!audience.length) audience = (await this._nobodyContacts(ctx, ticket)).people.map((p) => p.id);
        await this._tell(ctx, {
          technicianIds: audience,
          title: `${priorityWord(ticket.priority)} ticket ${ticketDisplayRef(ticket)}: ${from.name} is away`,
          lines: [this._subjectLine(ticket), sentence, awayPhrase(from.name, ownerState)],
          ticket,
          refKey: `urgent-owner-away:${ticket.id}:${row.id}`,
        });
      }
      return;
    }

    // QA 12-17: only somebody with enough shift left takes a ticket that just became urgent.
    const pick = await this.pickResponder(ctx.workspaceId, ticket, { exclude: [ownerId], now, minShiftLeftMinutes: this._minShiftLeft(settings), ctx });
    const becameAt = minutesToTime(localParts(now, ctx.timezone).minutes);
    if (pick.chosen) {
      // Claim: a clock for the current owner, so a crash mid-move leaves layer 3 to finish the job.
      await this._setClock(ctx, ticket.id, await this._clockFor(ctx, ticket, { ownerId }));
      await this._move(ctx, ticket, { layer: 'raise', owner, ownerState, pick, becameAt, out });
      return;
    }
    await this._nobodyAtWork(ctx, ticket, { layer: 'raise', owner, shortShift: pick.shortShift, handedBack: pick.handedBack, out });
  }

  /**
   * QA 12-21 defect 2 (review round 1): did the current owner take the ticket
   * THEMSELVES within the last N minutes (N = the larger of the tell and move
   * minutes)? Positive evidence only: the newest assignment activity naming
   * this owner was a self-pick or was made by the owner (a human, or their
   * personal key), or the open episode is a self-pick. Anybody else assigning
   * it — a coordinator, a Teams assign, a teammate, a FreshService echo — is
   * not a touch: that starts a fresh incident.
   * @returns {Promise<{ by: string|null, at: Date }|null>}
   */
  async _selfAssignedRecently(ctx, ticket, { now = ctx.now } = {}) {
    if (!ticket?.id || !ticket.assignedTechId) return null;
    const minutes = Math.max(Number(ctx.settings?.clockNotifyMinutes) || 0, Number(ctx.settings?.clockMoveMinutes) || 0, 15);
    const since = new Date(now.getTime() - minutes * MINUTE_MS);
    const owner = await this._person(ctx, ticket.assignedTechId);
    const isOurs = await this._isOurs(ctx);
    const acts = await soft(() => prisma.ticketActivity.findMany({
      where: { ticketId: ticket.id, performedAt: { gte: since }, activityType: { in: ASSIGN_ACTIVITY_TYPES } },
      select: { activityType: true, performedBy: true, performedAt: true, details: true },
      orderBy: { performedAt: 'desc' },
      take: 10,
    }), []);
    // The newest assignment decides.
    const latest = acts[0] || null;
    if (latest && Number(latest.details?.toTechId) === ticket.assignedTechId) {
      const d = latest.details || {};
      const human = ['human', 'personal_key'].includes(d.actorKind) && !isOurs(latest.performedBy);
      // Review round 2: the actor must be the owner, whatever the activity type says.
      const byOwner = Boolean((owner?.email && d.actorEmail && lc(d.actorEmail) === lc(owner.email))
        || (owner?.name && latest.performedBy && lc(latest.performedBy) === lc(owner.name)));
      if (human && byOwner) return { by: latest.performedBy || null, at: latest.performedAt };
      if (d.actorKind) return null;
    }
    // FreshService tickets picked up in FreshService: the open episode says so.
    const episode = await soft(() => prisma.ticketAssignmentEpisode.findFirst({
      where: { ticketId: ticket.id, endedAt: null },
      orderBy: { startedAt: 'desc' },
      select: { technicianId: true, startMethod: true, startAssignedByName: true, startedAt: true },
    }), null);
    if (!episode || episode.technicianId !== ticket.assignedTechId || new Date(episode.startedAt).getTime() < since.getTime()) return null;
    if (episode.startMethod !== 'self_picked') return null;
    return { by: episode.startAssignedByName || owner?.name || null, at: episode.startedAt };
  }

  // ---- layer 3: the clock ----------------------------------------------------

  async _evaluateClocks(ctx, out) {
    let cursor = 0;
    for (let seen = 0; seen < MAX_CLOCKS_PER_SWEEP;) {
      const clocks = await prisma.urgentResponseClock.findMany({
        where: { workspaceId: ctx.workspaceId, state: { in: ACTIVE_STATES }, ticketId: { gt: cursor } },
        orderBy: { ticketId: 'asc' },
        take: CLOCK_BATCH,
      });
      if (!clocks.length) break;
      const ids = clocks.map((c) => c.ticketId);
      const tickets = await prisma.ticket.findMany({ where: { id: { in: ids }, workspaceId: ctx.workspaceId }, select: TICKET_SELECT, take: ids.length });
      const byId = new Map(tickets.map((t) => [t.id, t]));
      for (const clock of clocks) {
        try {
          await this._evaluateClock(ctx, clock, byId.get(clock.ticketId) || null, out);
        } catch (err) {
          out.errors += 1;
          logger.warn('Urgent response: evaluating the clock failed', { ticketId: clock.ticketId, workspaceId: ctx.workspaceId, error: err.message });
        }
      }
      cursor = ids[ids.length - 1];
      seen += clocks.length;
      if (clocks.length < CLOCK_BATCH) break;
    }
  }

  /** Why an active clock no longer applies, or null. */
  _leftScope(ctx, clock, ticket) {
    if (!ticket || !ctx.openStatuses.includes(ticket.status)) return 'closed';
    if (ticket.parkedUntil) return 'parked';
    if (!ticket.assignedTechId) return 'unassigned';
    if (ticket.assignedTechId !== clock.ownerTechnicianId) return 'owner_changed';
    const inScope = clock.state === 'waiting' ? ctx.scope.includes(ticket.priority) : clockCovers(ctx.settings, ticket.priority);
    return inScope ? null : 'priority_lowered';
  }

  async _evaluateClock(ctx, clock, ticket, out) {
    const { now } = ctx;
    const stop = async (reason) => {
      if (await this._claim(clock, { state: 'stopped', stoppedAt: now, stopReason: reason })) out.stopped += 1;
    };
    // A clock started in the other mode (Shadow ↔ Live) is not this mode's to finish.
    if (clock.shadow !== ctx.shadow) return stop('mode_off');
    const left = this._leftScope(ctx, clock, ticket);
    if (left) return stop(left);
    if ((await this._touchedSince(ctx, ticket, clock.startedAt)).touched) return stop('touched');
    // QA 12-21: "I opened it" holds the clock until the pause runs out.
    if (clock.pausedUntil && now.getTime() < new Date(clock.pausedUntil).getTime()) return null;

    if (clock.state === 'waiting') return this._evaluateWaiting(ctx, clock, ticket, out);
    // The move first (QA 12-21: it may come before the notice). A notice that is
    // due as well goes out on the next pass, about the new owner — once per incident.
    if (clock.moveAt && now.getTime() >= new Date(clock.moveAt).getTime()) return this._clockMove(ctx, clock, ticket, out);
    const { teamNotifiedAt } = this._incidentOf(clock);
    if (clock.notifyAt && !teamNotifiedAt && now.getTime() >= new Date(clock.notifyAt).getTime()) return this._clockNotify(ctx, clock, ticket, out);
    return null;
  }

  /** The notify deadline: the people at work are told, once per incident (QA 12-21). */
  async _clockNotify(ctx, clock, ticket, out) {
    const { settings, now } = ctx;
    if (!(await this._claim(clock, { notifiedAt: now, teamNotifiedAt: now }, { notifiedAt: null, teamNotifiedAt: null }))) return;
    const owner = await this._person(ctx, ticket.assignedTechId);
    const from = who(ticket.assignedTechId, nameOf(owner, ticket.assignedTechId));
    const { incidentStartedAt } = this._incidentOf(clock);
    const sentence = sentenceFor('team_told', { shadow: ctx.shadow, priority: ticket.priority, minutes: settings.clockNotifyMinutes });
    const row = await this._record(ctx, {
      ticket,
      layer: 'clock',
      action: 'team_told',
      from,
      sentence,
      details: { incidentStartedAt, moves: clock.moveCount || 0 },
      dedupeKey: `clock:${ticket.id}:${new Date(incidentStartedAt).toISOString()}:team_told`,
    });
    if (!row || row === 'duplicate') return;
    out.told += 1;
    const moveAtWords = clock.moveAt && new Date(clock.moveAt).getTime() > now.getTime()
      ? `at ${minutesToTime(localParts(new Date(clock.moveAt), ctx.timezone).minutes)} ${zoneCity(ctx.timezone)} time`
      : `after ${settings.clockMoveMinutes} minutes`;
    await this._tell(ctx, {
      technicianIds: await this._audience(ctx, ticket),
      title: `${priorityWord(ticket.priority)} ticket ${ticketDisplayRef(ticket)} has not been touched for ${settings.clockNotifyMinutes} minutes`,
      lines: [
        this._subjectLine(ticket),
        sentence,
        `It is with ${from.name}${clock.moveCount ? ` (moved ${clock.moveCount} time${clock.moveCount === 1 ? '' : 's'} so far)` : ''}.`,
        !clock.moveAt
          ? 'Somebody passed it on by hand, so it is not moved automatically.'
          : settings.maxMoves > clock.moveCount
            ? `If nobody touches it, it moves to someone at work ${moveAtWords}.`
            : `If nobody touches it, it goes to the coordinator ${moveAtWords}.`,
      ],
      ticket,
      refKey: `urgent-team-told:${ticket.id}:${row.id}`,
      ackFor: ticket.assignedTechId,
    });
  }

  /** The move deadline: the next person at work, or the coordinator when the chain is used up. */
  async _clockMove(ctx, clock, ticket, out) {
    const { settings, now } = ctx;
    const owner = await this._person(ctx, ticket.assignedTechId);
    const ownerState = this._state(ctx, owner, now);
    const chain = clock.chainTechnicianIds || [];
    // QA 12-21 defect 2: never move a ticket its owner took themselves within the last N minutes
    // — while they are at work (review round 2), or when the raise layer does not cover it.
    const selfCounts = this._state(ctx, owner, now, settings.assignGraceMinutes).atWork || !raiseCovers(settings, ticket.priority);
    if (selfCounts && await this._selfAssignedRecently(ctx, ticket)) {
      if (await this._claim(clock, { state: 'stopped', stoppedAt: now, stopReason: 'touched' })) out.stopped += 1;
      return null;
    }
    if (clock.moveCount >= settings.maxMoves) return this._toCoordinator(ctx, clock, ticket, owner, out);

    const incident = this._incidentOf(clock);
    const pick = await this.pickResponder(ctx.workspaceId, ticket, { exclude: [...chain, ticket.assignedTechId], now, ctx });
    if (!pick.chosen) {
      return this._nobodyAtWork(ctx, ticket, {
        layer: 'clock', owner, startedAt: clock.startedAt, notifyAt: clock.notifyAt, moveAt: clock.moveAt, notifiedAt: clock.notifiedAt, moveCount: clock.moveCount, chain, handedBack: pick.handedBack, out, incident,
      });
    }
    if (!(await this._claim(clock, { state: 'stopped', stoppedAt: now, stopReason: 'moved' }, { moveCount: clock.moveCount }))) return null;
    return this._move(ctx, ticket, {
      layer: 'clock', owner, ownerState, pick, moveCount: clock.moveCount, chain, startedAt: clock.startedAt, minutes: settings.clockMoveMinutes, out, incident,
    });
  }

  /**
   * A waiting clock: nobody was at work. A clock that waits since its move
   * deadline (moveAt kept) moves as soon as anybody else is at work; one that
   * waits since the ticket became urgent goes back to a running clock when
   * its owner comes on shift first.
   */
  async _evaluateWaiting(ctx, clock, ticket, out) {
    const { settings, now } = ctx;
    const owner = await this._person(ctx, ticket.assignedTechId);
    const ownerState = this._state(ctx, owner, now, settings.assignGraceMinutes);
    const chain = clock.chainTechnicianIds || [];
    const layer = clock.moveAt ? 'clock' : 'raise';

    const incident = this._incidentOf(clock);
    const restart = async () => {
      // A raise that waited all night for its owner starts its incident when they arrive (nothing ran before).
      const data = await this._clockFor(ctx, ticket, {
        ownerId: ticket.assignedTechId, moveCount: clock.moveCount, chain, incident: layer === 'raise' ? null : incident,
      });
      if (await this._claim(clock, data) && data.state === 'running') out.started += 1;
    };
    if (layer === 'raise' && ownerState.atWork) return restart();

    // A raise that waited for somebody: they still need enough shift left (QA 12-17). Clock moves are unchanged.
    const pick = await this.pickResponder(ctx.workspaceId, ticket, {
      exclude: [...chain, ticket.assignedTechId], now, minShiftLeftMinutes: layer === 'raise' ? this._minShiftLeft(settings) : 0, ctx,
    });
    if (!pick.chosen) {
      if (layer === 'clock' && ownerState.atWork) return restart();
      if (!(await this._onCallFreeAgain(ctx, pick.handedBack))) return null;
      return this._nobodyAtWork(ctx, ticket, {
        layer, owner, startedAt: clock.startedAt, notifyAt: clock.notifyAt, moveAt: clock.moveAt, notifiedAt: clock.notifiedAt,
        moveCount: clock.moveCount, chain, shortShift: pick.shortShift, handedBack: pick.handedBack, out, incident,
      });
    }
    if (!(await this._claim(clock, { state: 'stopped', stoppedAt: now, stopReason: 'moved' }))) return null;
    return this._move(ctx, ticket, {
      layer,
      owner,
      ownerState,
      pick,
      moveCount: clock.moveCount,
      chain,
      startedAt: clock.startedAt,
      minutes: layer === 'clock' ? settings.clockMoveMinutes : null,
      becameAt: layer === 'raise' ? minutesToTime(localParts(new Date(clock.startedAt), ctx.timezone).minutes) : null,
      out,
      incident,
    });
  }

  /**
   * The chain is used up: the ticket's coordinator gets it — its group's
   * coordinator or backup when at work, else the first workspace coordinator
   * at work (the first active one when nobody is) — is told, and the clock
   * ends. In mode 'all' every workspace coordinator is told too.
   */
  async _toCoordinator(ctx, clock, ticket, owner, out) {
    const { now } = ctx;
    if (!(await this._claim(clock, { state: 'stopped', stoppedAt: now, stopReason: 'coordinator' }))) return;
    out.stopped += 1;
    const from = who(ticket.assignedTechId, nameOf(owner, ticket.assignedTechId));
    const resolved = await this._coordinatorNotGivingBack(ctx, ticket, await this._coordinatorFor(ctx, ticket));
    const usable = resolved.person?.isActive ? resolved.person : null;
    const alreadyOwner = Boolean(usable && usable.id === ticket.assignedTechId);
    const key = `clock:${ticket.id}:${new Date(clock.startedAt).toISOString()}:coordinator`;
    // Mode 'all': the other workspace coordinators are told as well.
    const others = usable ? resolved.notifyPeople.filter((p) => p.id !== usable.id) : [];
    const base = {
      shadow: ctx.shadow, priority: ticket.priority, from: from.name, moves: clock.moveCount,
      role: usable ? resolved.source : null, group: resolved.groupName, awayNote: resolved.awayNote, alsoTold: others.map((p) => p.name),
    };

    let to = usable && !alreadyOwner ? who(usable.id, usable.name) : null;
    if (to && !ctx.shadow) {
      try {
        await this.moveTicket(ticket, usable);
        // The stopped row follows the ticket, or the next sweep would read a new owner as a new cycle.
        await prisma.urgentResponseClock.updateMany({ where: { ticketId: ticket.id, state: 'stopped' }, data: { ownerTechnicianId: usable.id } });
      } catch (err) {
        await this._failed(ctx, ticket, {
          layer: 'clock', from, to, attempts: [{ technicianId: usable.id, name: usable.name, error: String(err.message || err).slice(0, 300) }], startedAt: clock.startedAt, out, keepClock: true,
        });
        to = null;
      }
    }
    // A move to a usable coordinator that was refused is not "nobody at work": no away note then.
    const refused = Boolean(usable && !to && !alreadyOwner);
    const sentence = sentenceFor('coordinator', { ...base, to: to?.name || null, alreadyOwner, ...(refused ? { awayNote: null } : {}) });
    const row = await this._record(ctx, {
      ticket,
      layer: 'clock',
      action: 'coordinator',
      from,
      to,
      sentence,
      details: {
        moves: clock.moveCount,
        coordinatorTechnicianId: usable?.id ?? null,
        coordinatorSource: usable ? resolved.source : null,
        groupId: resolved.groupId ?? null,
        reason: resolved.reason,
        ...(usable && resolved.source === 'workspace' ? { coordinatorMode: resolved.mode || 'first_available', ownerAway: resolved.ownerAway === true } : {}),
        ...(others.length ? { alsoToldTechnicianIds: others.map((p) => p.id) } : {}),
      },
      dedupeKey: key,
    });
    if (row && row !== 'duplicate' && usable) {
      await this._tell(ctx, {
        technicianIds: uniq([usable.id, ...others.map((p) => p.id), from.id]),
        title: `${priorityWord(ticket.priority)} ticket ${ticketDisplayRef(ticket)} is still untouched`,
        lines: [this._subjectLine(ticket), sentence],
        ticket,
        refKey: `urgent-coordinator:${ticket.id}:${row.id}`,
      });
    }
  }

  // ---- layer 1: when assigning -----------------------------------------------

  /**
   * Called by the AI pipeline just before it writes an auto-assignment: the
   * ticket never goes to someone who is not at work (or starting within the
   * grace minutes) — the best person at work gets it instead.
   *
   * @param {{ workspaceId: number, ticket: object, techId: number, assessedPriorityId?: number|null, runId?: number|null,
   *   now?: Date, dryRun?: boolean }} input
   *   `ticket`: at least `{ id }`; category ids on it win over the saved row (the run has not persisted them yet).
   *   `dryRun`: the pipeline applies nothing, so the guard is Shadow whatever the mode.
   * @returns {{ outcome: 'keep'|'redirect'|'hold'|'on_call', techId: number|null, techName?: string|null, sentence: string|null, shadow: boolean }}
   *   Shadow results describe what would have happened; the caller changes nothing. Any error → keep.
   */
  async guardAutoAssignment({ workspaceId, ticket, techId, assessedPriorityId = null, runId = null, now = new Date(), dryRun = false } = {}) {
    const keep = { outcome: 'keep', techId: techId ?? null, sentence: null, shadow: false };
    try {
      const ws = Number(workspaceId);
      const originalId = Number(techId);
      if (!isPositiveId(originalId) || !ticket?.id || SANDBOX_WORKSPACES.includes(ws)) return keep;
      const mode = await settingsService.getMode(ws);
      if (mode === 'off') return keep;
      const settings = await settingsService.getSettings(ws, { suggest: false });
      if (settings.unreadable) {
        logger.warn('Urgent response: settings could not be read; the assignment goes ahead unchanged', { workspaceId: ws, ticketId: ticket.id });
        return keep;
      }
      const saved = await soft(() => prisma.ticket.findUnique({ where: { id: Number(ticket.id) }, select: TICKET_SELECT }), null);
      const row = { ...(saved || {}), ...Object.fromEntries(Object.entries(ticket).filter(([, v]) => v !== undefined && v !== null)), workspaceId: ws };
      // Layer 1 runs before the native priority is written: the run's assessed priority, then the saved one.
      const priority = assignPriorityOf(row, assessedPriorityId);
      if (!settings.assignEnabled || !settings.assignPriorities.includes(priority)) return keep;

      const ctx = await this._context(ws, now, { mode: dryRun ? 'observe' : mode, settings });
      const original = await this._person(ctx, originalId);
      // QA 12-17: the AI's pick must also have enough shift left (Shadow judges the same way).
      const minShiftLeft = this._minShiftLeft(settings);
      const state = this._state(ctx, original, now, settings.assignGraceMinutes, minShiftLeft);
      if (state.atWork) return keep;

      const shadow = ctx.shadow;
      const from = who(originalId, nameOf(original, originalId));
      const reason = awayPhrase(from.name, state);
      const guarded = { ...row, priority };
      const key = runId ? `assign:${runId}` : null;
      const pick = await this.pickResponder(ws, guarded, {
        exclude: [originalId], now, graceMinutes: settings.assignGraceMinutes, minShiftLeftMinutes: minShiftLeft, ctx,
      });
      // The AI's own pick counts among the people whose shift ends too soon (they lead the sentence).
      const shortShift = [
        ...(state.reason === 'shift_ending' ? [{ id: originalId, name: from.name, minutes: state.shiftLeftMinutes ?? 0 }] : []),
        ...(pick.shortShift || []),
      ];
      const handedBack = pick.handedBack || [];
      const gaveBack = handedBack.filter((p) => p.atWork).map((p) => p.name);
      const shortCtx = {
        ...(shortShift.length ? { shortShift, reason: state.reason === 'shift_ending' ? null : reason } : {}),
        ...(gaveBack.length ? { handedBack: gaveBack } : {}),
      };

      if (pick.chosen) {
        const to = who(pick.chosen.id, pick.chosen.name);
        const sentence = sentenceFor('redirected', { shadow, priority, from: from.name, to: to.name, reason });
        await this._record(ctx, {
          ticket: guarded, layer: 'assign', action: 'redirected', from, to, sentence, priority, dedupeKey: key,
          details: { runId, why: pick.chosen.why, considered: pick.considered.slice(0, 10).map((p) => ({ id: p.id, name: p.name, why: p.why })) },
        });
        return { outcome: 'redirect', techId: to.id, techName: to.name, sentence, shadow };
      }

      // Nobody is at work.
      let onCall = null;
      if (settings.nobodyMode === 'on_call') {
        const current = await soft(() => onCallService.current(ws, now), null);
        const fits = current?.technician && !current.onLeaveNoCover && !this._onCallGaveItBack(handedBack, current.technician.id, now) ? await this._person(ctx, current.technician.id) : null;
        // A FreshService ticket can only go to somebody with a FreshService seat.
        if (fits?.isActive && (guarded.origin === 'ticketpulse' || (fits.freshserviceId && fits.origin !== 'local'))) onCall = fits;
      }
      if (onCall) {
        const to = who(onCall.id, onCall.name);
        let sms = null;
        if (!shadow) {
          const notifier = await soft(() => this._notifier(), null);
          sms = notifier
            ? await notifier.textOnCall(onCall, `Ticket Pulse: ${priorityWord(priority)} ticket ${this._subjectLine(guarded)} is yours as the on-call person. ${nobodyAtWorkLine(shortShift, gaveBack)}`)
            : { sent: false, reason: 'send_failed' };
        }
        const sentence = sentenceFor('on_call_assigned', {
          shadow, priority, to: to.name, texted: sms?.sent === true, ...shortCtx,
        });
        const logged = await this._record(ctx, {
          ticket: guarded, layer: 'assign', action: 'on_call_assigned', from: onCall.id === originalId ? null : from, to, sentence, priority, dedupeKey: key,
          details: {
            runId,
            sms: sms ? { sent: sms.sent === true, reason: sms.reason || null } : null,
            ...(shortShift.length ? { shortShift, minShiftLeftMinutes: minShiftLeft } : {}),
          },
        });
        await this._tell(ctx, {
          technicianIds: [onCall.id],
          title: `${priorityWord(priority)} ticket ${ticketDisplayRef(guarded)} is with the on-call person, ${to.name}`,
          lines: [this._subjectLine(guarded), sentence],
          ticket: guarded,
          refKey: `urgent-on-call:${guarded.id}:${logged?.id || runId || now.getTime()}`,
        });
        return { outcome: 'on_call', techId: to.id, techName: to.name, sentence, shadow };
      }

      const { person: contact, people: contacts } = await this._nobodyContacts(ctx, guarded);
      const sentence = sentenceFor('held', { shadow, layer: 'assign', priority, from: from.name, ...shortCtx });
      const logged = await this._record(ctx, {
        ticket: guarded,
        layer: 'assign',
        action: 'held',
        from,
        sentence,
        priority,
        dedupeKey: key,
        details: {
          runId,
          reason,
          contactTechnicianId: contact?.id ?? null,
          ...(contacts.length > 1 ? { contactTechnicianIds: contacts.map((p) => p.id) } : {}),
          ...(shortShift.length ? { shortShift, minShiftLeftMinutes: minShiftLeft } : {}),
        },
      });
      if (contact) {
        await this._tell(ctx, {
          technicianIds: contacts.map((p) => p.id),
          title: `${priorityWord(priority)} ticket ${ticketDisplayRef(guarded)}: nobody ${gaveBack.length ? 'else ' : ''}is at work`,
          lines: [this._subjectLine(guarded), sentence, 'It waits in Assignment Review.'],
          ticket: guarded,
          refKey: `urgent-held:${guarded.id}:${logged?.id || runId || now.getTime()}`,
        });
      }
      return { outcome: 'hold', techId: null, sentence, shadow };
    } catch (err) {
      logger.warn('Urgent response: the assignment guard failed, the assignment goes ahead', { ticketId: ticket?.id ?? null, workspaceId, error: err.message });
      return keep;
    }
  }

  /**
   * QA 12-17 review: would layer 1 accept this person for this run? Asked by
   * the pipeline AFTER Level match, Time-zone fit and Spread moved a ticket,
   * so a later rule cannot hand an Urgent or High ticket to someone who is
   * not at work or whose shift is about to end. Reads only: no log row, no
   * notice, no text. Any error or unreadable settings → not in scope.
   * @returns {Promise<{ inScope: boolean, shadow?: boolean, available?: boolean, reason?: string, phrase?: string, techName?: string|null }>}
   */
  async isAvailableForAssign({ workspaceId, ticket, techId, assessedPriorityId = null, now = new Date(), dryRun = false } = {}) {
    const out = { inScope: false };
    try {
      const ws = Number(workspaceId);
      const id = Number(techId);
      if (!isPositiveId(id) || !ticket?.id || SANDBOX_WORKSPACES.includes(ws)) return out;
      const mode = await settingsService.getMode(ws);
      if (mode === 'off') return out;
      const settings = await settingsService.getSettings(ws, { suggest: false });
      if (settings.unreadable) return out;
      const saved = await soft(() => prisma.ticket.findUnique({ where: { id: Number(ticket.id) }, select: TICKET_SELECT }), null);
      const priority = assignPriorityOf({ ...(saved || {}), ...ticket }, assessedPriorityId);
      if (!settings.assignEnabled || !settings.assignPriorities.includes(priority)) return out;
      const ctx = await this._context(ws, now, { mode: dryRun ? 'observe' : mode, settings });
      const person = await this._person(ctx, id);
      const state = this._state(ctx, person, now, settings.assignGraceMinutes, this._minShiftLeft(settings));
      const name = nameOf(person, id);
      return {
        inScope: true, shadow: ctx.shadow, available: state.atWork === true, reason: state.reason, phrase: state.atWork ? null : awayPhrase(name, state), techName: name,
      };
    } catch (err) {
      logger.warn('Urgent response: the final-pick check failed; the pick stands', { workspaceId, ticketId: ticket?.id ?? null, error: err.message });
      return out;
    }
  }

  // ---- reads -----------------------------------------------------------------

  _item(row, ticket) {
    return {
      id: row.id,
      createdAt: row.createdAt,
      layer: row.layer,
      action: row.action,
      shadow: row.shadow === true,
      priority: row.priority ?? null,
      ticket: ticket ? { id: ticket.id, displayRef: ticketDisplayRef(ticket), subject: ticket.subject || null } : null,
      from: who(row.fromTechnicianId, row.fromName),
      to: who(row.toTechnicianId, row.toName),
      sentence: row.sentence || null,
      details: row.details ?? null,
      undoable: this.isUndoable(row, ticket),
      undoneAt: row.undoneAt || null,
      undoneBy: row.undoneBy || null,
    };
  }

  /**
   * The log, newest first, paged by id.
   * @param {{ limit?: number, before?: number, layer?: string, shadow?: boolean|string }} opts
   *   `shadow`: true / 'true' = Shadow rows only, false / 'false' = live rows only, anything else = both.
   * @returns {{ items: object[], nextBefore: number|null }} `nextBefore` = pass it as `before` for the next page.
   */
  async listActions(workspaceId, { limit = 50, before = null, layer = null, shadow = null } = {}) {
    const ws = Number(workspaceId);
    const take = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const beforeId = Number(before);
    const onlyShadow = shadow === true || shadow === 'true' ? true : (shadow === false || shadow === 'false' ? false : null);
    const rows = await soft(() => prisma.urgentResponseAction.findMany({
      where: {
        workspaceId: ws,
        ...(Number.isInteger(beforeId) && beforeId > 0 ? { id: { lt: beforeId } } : {}),
        ...(LAYERS.includes(layer) ? { layer } : {}),
        ...(onlyShadow === null ? {} : { shadow: onlyShadow }),
      },
      orderBy: { id: 'desc' },
      take: take + 1,
    }), []);
    const page = rows.slice(0, take);

    // One batched read for the ticket of every row on the page.
    const ticketIds = [...new Set(page.map((r) => r.ticketId).filter(Boolean))];
    const tickets = ticketIds.length ? await soft(() => prisma.ticket.findMany({
      where: { id: { in: ticketIds }, workspaceId: ws },
      select: { id: true, subject: true, origin: true, nativeNumber: true, freshserviceTicketId: true, assignedTechId: true },
      take: ticketIds.length,
    }), []) : [];
    const byId = new Map(tickets.map((t) => [t.id, t]));

    return {
      items: page.map((row) => this._item(row, row.ticketId ? byId.get(row.ticketId) : null)),
      nextBefore: rows.length > take ? page[page.length - 1].id : null,
    };
  }

  /** One log row of this workspace (the routes check ownership with it before acting on an id). */
  async getAction(workspaceId, actionId) {
    const row = await soft(() => prisma.urgentResponseAction.findFirst({ where: { id: Number(actionId) || 0, workspaceId: Number(workspaceId) } }));
    if (!row) throw new NotFoundError('That log entry was not found');
    return row;
  }

  /** A live move with a "from" person, not undone yet, whose ticket is still with the "to" person. */
  isUndoable(row, ticket) {
    return Boolean(
      row && ticket
      && row.shadow !== true
      && UNDOABLE_ACTIONS.includes(row.action)
      && !row.undoneAt
      && row.fromTechnicianId && row.toTechnicianId
      && ticket.assignedTechId === row.toTechnicianId,
    );
  }

  /** Counts by action between two instants, live and Shadow apart; `moved` also split by layer. */
  async _counts(workspaceId, { since, until = null }) {
    const groups = await soft(() => prisma.urgentResponseAction.groupBy({
      by: ['action', 'shadow', 'layer'],
      where: {
        workspaceId: Number(workspaceId),
        createdAt: { gte: since, ...(until ? { lt: until } : {}) },
        action: { in: Object.keys(STAT_KEYS) },
      },
      _count: { _all: true },
    }), []);
    const out = { live: emptyCounts(), shadow: emptyCounts() };
    for (const g of groups) {
      const key = STAT_KEYS[g.action];
      if (!key) continue;
      const side = out[g.shadow ? 'shadow' : 'live'];
      const n = g._count?._all || 0;
      side[key] += n;
      if (g.action === 'moved' && g.layer === 'raise') side.raiseMoved += n;
      if (g.action === 'moved' && g.layer === 'clock') side.clockMoved += n;
    }
    return out;
  }

  /**
   * Counts of the last `days` days, live and Shadow apart. No per-person numbers.
   * @returns {{ days: number, live: object, shadow: object }} keys: redirected, held, moved, toldOwnerAway, teamTold,
   *   coordinator, onCallAssigned, undone, raiseMoved, clockMoved (moved = raiseMoved + clockMoved).
   */
  async stats(workspaceId, { days = 30, now = new Date() } = {}) {
    const span = Math.min(Math.max(Number(days) || 30, 1), 365);
    const counts = await this._counts(workspaceId, { since: new Date(now.getTime() - span * DAY_MS) });
    return { days: span, ...counts };
  }

  /**
   * The clock line of the ticket page: only in Live mode, only while the clock
   * runs or waits.
   * @returns {{ state, startedAt, notifyAt, moveAt, notifiedAt, notifyMinutes, moveMinutes } | null}
   */
  async clockView(ticketId, { viewerTechnicianId = null, assignedTechId = null } = {}) {
    const row = await soft(() => prisma.urgentResponseClock.findUnique({ where: { ticketId: Number(ticketId) || 0 } }), null);
    if (!row || !ACTIVE_STATES.includes(row.state) || row.shadow) return null;
    const settings = await soft(() => settingsService.getSettings(row.workspaceId, { suggest: false }), null);
    if (settings?.mode !== 'live') return null;
    // QA 12-21: only the person it is with sees "I'm on it" and sends the view heartbeat.
    const viewerIsOwner = isPositiveId(Number(viewerTechnicianId)) && Number(viewerTechnicianId) === row.ownerTechnicianId
      && (assignedTechId === null || Number(assignedTechId) === row.ownerTechnicianId);
    const { incidentStartedAt, teamNotifiedAt } = this._incidentOf(row);
    return {
      state: row.state,
      startedAt: row.startedAt,
      notifyAt: row.notifyAt || null,
      moveAt: row.moveAt || null,
      // Passed on by a person: the team is reminded, the ticket is not moved (24 Dec 2026).
      ...(row.state === 'running' && !row.moveAt ? { remindOnly: true } : {}),
      notifiedAt: teamNotifiedAt || null,
      incidentStartedAt: incidentStartedAt || null,
      pausedUntil: row.pausedUntil && new Date(row.pausedUntil).getTime() > Date.now() ? row.pausedUntil : null,
      notifyMinutes: settings.clockNotifyMinutes,
      moveMinutes: settings.clockMoveMinutes,
      canAck: viewerIsOwner && settings.ackEnabled !== false,
      watchView: viewerIsOwner && settings.ownerViewAcks === true && row.state === 'running',
      viewAckSeconds: VIEW_ACK_SECONDS,
    };
  }

  // ---- "I'm on it" (QA 12-21) -------------------------------------------------

  /**
   * The owner says "I'm on it": the clock stops (stop_reason 'acknowledged'),
   * the Log says "<name> is on it (how)", and nobody is told.
   * @param {{ ticketId: number, technicianId: number, via?: 'page'|'email'|'teams'|'sms', jti?: string|null,
   *   userAgent?: string|null, workspaceId?: number|null, now?: Date }} input
   *   `workspaceId` (the ticket page) must match the ticket's; a link has none.
   *   `jti`: a link's token id. A link used before still marks a NEWER clock of the
   *   same owner while it is valid; otherwise "This link was already used".
   * @returns {{ acknowledged: boolean, already?: boolean, reason?: string, message: string, ticket: object|null, at?: Date }}
   * @throws AuthorizationError when the ticket is not with that person.
   */
  async acknowledge({
    ticketId, technicianId, via = 'page', jti = null, userAgent = null, workspaceId = null, now = new Date(),
  } = {}) {
    const ticket = await soft(() => prisma.ticket.findUnique({ where: { id: Number(ticketId) || 0 }, select: TICKET_SELECT }), null);
    if (!ticket || (workspaceId !== null && Number(workspaceId) !== ticket.workspaceId)) throw new NotFoundError('That ticket was not found');
    const view = { id: ticket.id, displayRef: ticketDisplayRef(ticket), subject: ticket.subject || null };
    if (!isPositiveId(Number(technicianId)) || ticket.assignedTechId !== Number(technicianId)) {
      throw new AuthorizationError("Only the person it's assigned to can mark this", 'not_owner');
    }
    const settings = await settingsService.getSettings(ticket.workspaceId, { suggest: false });
    if (settings.unreadable) throw new Error('The urgent response settings could not be read just now. Try again in a moment.');
    if (settings.ackEnabled === false) {
      return { acknowledged: false, reason: 'off', message: '"I\'m on it" is switched off in this workspace.', ticket: view };
    }
    const clock = await soft(() => prisma.urgentResponseClock.findUnique({ where: { ticketId: ticket.id } }), null);
    const live = settings.mode === 'live' && clock && !clock.shadow && clock.ownerTechnicianId === ticket.assignedTechId;
    if (!live || !ACTIVE_STATES.includes(clock.state)) {
      const already = clock?.stopReason === 'acknowledged' && clock.ownerTechnicianId === ticket.assignedTechId;
      if (already) return { acknowledged: true, already: true, reason: 'already', message: 'Already marked: you are on it.', ticket: view };
      if (jti) {
        const used = await soft(() => prisma.urgentResponseAction.findFirst({
          where: { ticketId: ticket.id, action: 'acknowledged', dedupeKey: { startsWith: `ack-token:${jti}:` } },
          select: { id: true },
        }), null);
        if (used) return { acknowledged: false, reason: 'used', message: 'This link was already used. Open the ticket.', ticket: view };
      }
      return { acknowledged: false, reason: 'no_clock', message: 'Nothing to stop: the clock is not running on this ticket.', ticket: view };
    }
    const claimed = await this._claim(clock, { state: 'stopped', stoppedAt: now, stopReason: 'acknowledged', pausedUntil: null });
    if (!claimed) return { acknowledged: false, reason: 'changed', message: 'The ticket changed just now. Open it to see where it stands.', ticket: view };
    const ctx = { workspaceId: ticket.workspaceId, now, shadow: false, settings };
    const owner = await soft(() => prisma.technician.findFirst({ where: { id: ticket.assignedTechId, workspaceId: ticket.workspaceId }, select: { id: true, name: true } }), null);
    const to = who(ticket.assignedTechId, nameOf(owner, ticket.assignedTechId));
    const startedIso = new Date(clock.startedAt).toISOString();
    // Nobody is told: the row and the ticket activity only. How it was marked rides along (review round 1).
    await this._record(ctx, {
      ticket,
      layer: 'clock',
      action: 'acknowledged',
      to,
      sentence: sentenceFor('acknowledged', { to: to.name, via }),
      details: {
        via,
        ...(via === 'sms' ? { note: 'marked from a text link', userAgent: String(userAgent || '').slice(0, 300) || null } : {}),
        incidentStartedAt: this._incidentOf(clock).incidentStartedAt,
      },
      dedupeKey: jti ? `ack-token:${jti}:${startedIso}` : `ack:${ticket.id}:${startedIso}`,
    });
    return { acknowledged: true, message: 'Thanks. The clock has stopped and nobody else was told.', ticket: view, at: now };
  }

  /**
   * QA 12-21 optional sensor ("Owner viewing counts", off by default): the
   * owner's ticket page sends a heartbeat every ~20 s while it is visible and
   * focused. Heartbeats less than VIEW_GAP_MS apart add up; after
   * VIEW_ACK_SECONDS in a row the clock pauses VIEW_PAUSE_MINUTES (once per
   * clock), logged "<name> opened it". It lapses unless they act. Never for
   * anyone but the owner. Never throws.
   * @returns {{ paused: boolean, reason?: string, pausedUntil?: Date, seconds?: number }}
   */
  async ownerViewing({ ticketId, technicianId, workspaceId = null, now = new Date() } = {}) {
    try {
      const key = `${Number(ticketId)}:${Number(technicianId)}`;
      const seen = this._views.get(key);
      if (seen && now.getTime() - seen.last < VIEW_MIN_INTERVAL_MS) return { paused: false, reason: 'too_soon' };
      const since = seen && now.getTime() - seen.last <= VIEW_GAP_MS ? seen.since : now.getTime();
      this._views.set(key, { since, last: now.getTime() });
      if (this._views.size > 5000) this._views.delete(this._views.keys().next().value);
      const seconds = Math.floor((now.getTime() - since) / 1000);
      if (seconds < VIEW_ACK_SECONDS) return { paused: false, reason: 'counting', seconds };

      const clock = await soft(() => prisma.urgentResponseClock.findUnique({ where: { ticketId: Number(ticketId) || 0 } }), null);
      if (!clock || clock.state !== 'running' || clock.shadow || clock.ownerTechnicianId !== Number(technicianId)) return { paused: false, reason: 'no_clock' };
      if (workspaceId !== null && Number(workspaceId) !== clock.workspaceId) return { paused: false, reason: 'no_clock' };
      if (clock.pausedUntil) return { paused: false, reason: 'already' };
      const settings = await settingsService.getSettings(clock.workspaceId, { suggest: false });
      if (settings.unreadable || settings.mode !== 'live' || settings.ownerViewAcks !== true) return { paused: false, reason: 'off' };
      const ticket = await soft(() => prisma.ticket.findUnique({ where: { id: clock.ticketId }, select: TICKET_SELECT }), null);
      if (!ticket || ticket.assignedTechId !== clock.ownerTechnicianId) return { paused: false, reason: 'no_clock' };

      const pausedUntil = new Date(now.getTime() + VIEW_PAUSE_MINUTES * MINUTE_MS);
      const later = (at) => (at && new Date(at).getTime() > pausedUntil.getTime() ? at : pausedUntil);
      const { teamNotifiedAt } = this._incidentOf(clock);
      const claimed = await this._claim(clock, {
        pausedUntil,
        ...(clock.moveAt ? { moveAt: later(clock.moveAt) } : {}),
        ...(clock.notifyAt && !teamNotifiedAt ? { notifyAt: later(clock.notifyAt) } : {}),
      }, { pausedUntil: null });
      if (!claimed) return { paused: false, reason: 'changed' };
      const owner = await soft(() => prisma.technician.findFirst({ where: { id: clock.ownerTechnicianId }, select: { id: true, name: true } }), null);
      const to = who(clock.ownerTechnicianId, nameOf(owner, clock.ownerTechnicianId));
      await this._record({ workspaceId: clock.workspaceId, now, shadow: false }, {
        ticket,
        layer: 'clock',
        action: 'viewed',
        to,
        sentence: sentenceFor('viewed', { to: to.name, minutes: VIEW_PAUSE_MINUTES }),
        details: { seconds, pausedUntil },
        dedupeKey: `viewed:${clock.ticketId}:${new Date(clock.startedAt).toISOString()}`,
      });
      return { paused: true, pausedUntil, seconds };
    } catch (err) {
      logger.warn(`Urgent response: the owner-view heartbeat failed: ${err.message}`);
      return { paused: false, reason: 'error' };
    }
  }

  // ---- after-hours auto page (QA 12-21 Q1) -----------------------------------

  /**
   * The after-hours page went out for a ticket the AI rated Urgent: give it to
   * the on-call person (as `nobodyMode: on_call` does in the assign layer) and
   * log "Urgent after hours: paged and assigned to the on-call person." Shadow
   * logs what it would have done. Once per ticket (dedupe key). Never throws.
   * @returns {Promise<{ assigned: boolean, to: object|null, shadow: boolean, error?: string }>}
   */
  async assignOnCallAfterHours({ workspaceId, ticketId, shadow = false, eventId = null, now = new Date() } = {}) {
    const out = { assigned: false, to: null, shadow };
    try {
      const ws = Number(workspaceId);
      const settings = await settingsService.getSettings(ws, { suggest: false });
      if (settings.unreadable) return { ...out, error: 'settings_unreadable' };
      const ctx = await this._context(ws, now, { mode: shadow ? 'observe' : 'live', settings });
      const ticket = await soft(() => prisma.ticket.findFirst({ where: { id: Number(ticketId) || 0, workspaceId: ws }, select: TICKET_SELECT }), null);
      if (!ticket) return { ...out, error: 'ticket_not_found' };
      const current = await soft(() => onCallService.current(ws, now), null);
      const fits = current?.technician && !current.onLeaveNoCover ? await this._person(ctx, current.technician.id) : null;
      const onCall = fits?.isActive && (ticket.origin === 'ticketpulse' || (fits.freshserviceId && fits.origin !== 'local')) ? fits : null;
      const to = onCall ? who(onCall.id, onCall.name) : null;
      const from = ticket.assignedTechId && ticket.assignedTechId !== onCall?.id ? who(ticket.assignedTechId, nameOf(await this._person(ctx, ticket.assignedTechId), ticket.assignedTechId)) : null;
      const record = (ctxRow, extra) => this._record(ctxRow, {
        // Review round 2: Shadow and Live rows have their own keys (a Shadow row never blocks the Live one).
        ticket, layer: 'on_call', action: 'after_hours_paged', from, to, priority: 4, dedupeKey: `after-hours-page:${ctxRow.shadow ? 'shadow:' : ''}${ticket.id}`, ...extra,
      });
      if (ctx.shadow) {
        await record(ctx, { sentence: sentenceFor('after_hours_paged', { shadow: true, to: to?.name }), details: { eventId, shadow: true } });
        return { ...out, to };
      }
      if (!onCall) {
        await record(ctx, { sentence: sentenceFor('after_hours_paged', { to: null }), details: { eventId, reason: 'no_on_call' } });
        return out;
      }
      // Review round 1: only a ticket that is still unassigned at write time goes to on-call
      // (one conditional write); somebody who has it keeps it.
      let error = null;
      let keptWith = ticket.assignedTechId && ticket.assignedTechId !== onCall.id ? from : null;
      if (!keptWith && ticket.assignedTechId !== onCall.id) {
        try {
          const res = await this.moveTicket(ticket, onCall, { onlyIfUnassigned: true });
          if (res?.raced) {
            const fresh = await soft(() => prisma.ticket.findFirst({ where: { id: ticket.id }, select: { assignedTechId: true } }), null);
            const holder = fresh?.assignedTechId ? await this._person(ctx, fresh.assignedTechId) : null;
            keptWith = who(fresh?.assignedTechId ?? null, nameOf(holder, fresh?.assignedTechId)) || { id: null, name: 'someone else' };
          }
        } catch (err) {
          error = String(err.message || err).slice(0, 300);
        }
      }
      const assigned = !error && !keptWith;
      await record(ctx, {
        sentence: sentenceFor('after_hours_paged', {
          to: to.name, assigned, error, keptWith: keptWith?.name || null,
        }),
        details: { eventId, ...(error ? { error } : {}), ...(keptWith ? { keptWithTechnicianId: keptWith.id ?? null } : {}) },
      });
      // The on-call person's text carries "I'm on it" (a short-lived link).
      const ackSms = assigned ? this._ackSmsLine(ctx, { ...ticket, priority: 4 }, onCall.id) : '';
      return {
        ...out, assigned, to, ackSms, ...(keptWith ? { keptWith } : {}), ...(error ? { error } : {}),
      };
    } catch (err) {
      logger.warn('Urgent response: after-hours on-call assignment failed', { ticketId, workspaceId, error: err.message });
      return { ...out, error: err.message };
    }
  }

  // ---- hand-assigning to someone on leave (QA 12-21 Q3) ------------------------

  /**
   * Before a person assigns an Urgent or High ticket to someone on a full day
   * of leave (Live only): without `confirm` this throws a 409 with the
   * question; confirmed, it returns `{ onLeave: true, phrase }` and the
   * assignment goes ahead. The next sweep treats it like any hand-assignment
   * to someone away: `raiseManualAction` decides (default: it stays with them
   * and the people at work are told; "move" moves it). Any read failure lets
   * the assignment through unchanged. Unassigning or keeping the same person
   * never asks.
   * @returns {Promise<{ onLeave: boolean, phrase?: string, leaveUntil?: string|null }>}
   */
  async checkHandAssign({
    workspaceId, ticketId, technicianId, confirm = false, now = new Date(),
  } = {}) {
    const none = { onLeave: false };
    const id = Number(technicianId);
    if (!isPositiveId(id)) return none;
    let question = null;
    let result = none;
    try {
      const ws = Number(workspaceId);
      const ticket = await soft(() => prisma.ticket.findFirst({ where: { id: Number(ticketId) || 0, workspaceId: ws }, select: TICKET_SELECT }), null);
      if (!ticket || ticket.assignedTechId === id) return none;
      const priority = assignPriorityOf(ticket, null);
      if (![3, 4].includes(priority)) return none;
      if ((await settingsService.getMode(ws)) !== 'live') return none;
      const settings = await settingsService.getSettings(ws, { suggest: false });
      if (settings.unreadable) return none;
      const ctx = await this._context(ws, now, { mode: 'live', settings });
      const person = await this._person(ctx, id);
      if (!person) return none;
      const state = this._state(ctx, person, now);
      if (state.reason !== 'on_leave') return none;
      result = { onLeave: true, phrase: awayPhrase(person.name, state), leaveUntil: state.leaveUntil || null };
      if (!confirm) question = leaveConfirmText(state, priority);
    } catch (err) {
      logger.warn('Urgent response: the on-leave check before a hand-assignment failed; it goes ahead', { ticketId, workspaceId, error: err.message });
      return none;
    }
    if (question) {
      const err = new ConflictError(question);
      err.code = 'assignee_on_leave';
      err.details = { leaveUntil: result.leaveUntil };
      throw err;
    }
    return result;
  }

  /**
   * What the rule did between two instants, for the weekly admin e-mail.
   * @returns {{ mode: string, live: object, shadow: object, examples: Array<{ createdAt, sentence, ticketId, displayRef }> }}
   *   `live` / `shadow`: the keys of stats(). `examples`: at most five, live rows first, newest first.
   */
  async weeklySummary(workspaceId, { since, until = new Date() } = {}) {
    const ws = Number(workspaceId);
    const to = until instanceof Date ? until : new Date(until);
    const from = since ? new Date(since) : new Date(to.getTime() - 7 * DAY_MS);
    const mode = await settingsService.getMode(ws);
    const counts = await this._counts(ws, { since: from, until: to });
    const rows = await soft(() => prisma.urgentResponseAction.findMany({
      where: { workspaceId: ws, createdAt: { gte: from, lt: to }, ticketId: { not: null }, action: { in: Object.keys(STAT_KEYS).filter((a) => a !== 'undone') } },
      select: { id: true, createdAt: true, sentence: true, ticketId: true, shadow: true },
      orderBy: [{ shadow: 'asc' }, { createdAt: 'desc' }],
      take: 5,
    }), []);
    const ids = uniq(rows.map((r) => r.ticketId));
    const tickets = ids.length ? await soft(() => prisma.ticket.findMany({
      where: { id: { in: ids }, workspaceId: ws },
      select: { id: true, origin: true, nativeNumber: true, freshserviceTicketId: true },
      take: ids.length,
    }), []) : [];
    const byId = new Map(tickets.map((t) => [t.id, t]));
    return {
      mode,
      ...counts,
      examples: rows.map((r) => ({
        createdAt: r.createdAt, sentence: r.sentence || null, ticketId: r.ticketId, displayRef: byId.has(r.ticketId) ? ticketDisplayRef(byId.get(r.ticketId)) : null,
      })),
    };
  }

  // ---- undo ------------------------------------------------------------------

  /**
   * Move a ticket back: a live moved / redirected / on_call_assigned /
   * coordinator row with a "from" person, while the ticket is still with the
   * "to" person. Anything else is a 409 with a plain reason. Afterwards the
   * clock is stopped ('undone') so the rule does not move it again.
   * @param {number} actionId the log row (the route has checked its workspace)
   * @param {{ email?: string, name?: string }} actor the session user
   * @returns {object} the original row as a log item (listActions shape)
   */
  async undo(actionId, actor = null, { now = new Date() } = {}) {
    const row = await prisma.urgentResponseAction.findUnique({ where: { id: Number(actionId) || 0 } });
    if (!row) throw new NotFoundError('That log entry was not found');
    if (row.shadow) throw new ConflictError('This is a Shadow entry: nothing was moved, so there is nothing to undo');
    if (!UNDOABLE_ACTIONS.includes(row.action) || !row.fromTechnicianId || !row.toTechnicianId || !row.ticketId) throw new ConflictError('This entry did not move a ticket, so there is nothing to undo');
    if (row.undoneAt) throw new ConflictError('This has already been undone');
    const ticket = await prisma.ticket.findFirst({ where: { id: row.ticketId, workspaceId: row.workspaceId }, select: TICKET_SELECT });
    if (!ticket) throw new ConflictError('The ticket no longer exists');
    if (ticket.assignedTechId !== row.toTechnicianId) {
      throw new ConflictError(`The ticket has moved on since: it is no longer with ${row.toName || 'that person'}`);
    }

    const by = actor?.email || actor?.name || 'unknown';
    const claimed = await prisma.urgentResponseAction.updateMany({ where: { id: row.id, undoneAt: null }, data: { undoneAt: now, undoneBy: by } });
    if (!claimed.count) throw new ConflictError('This has already been undone');
    try {
      // Undo restores the owner it had: a fact, not a fresh pick (QA 11-30 #5a).
      await this.moveTicket(ticket, { id: row.fromTechnicianId }, { allowAssignableOnly: true, assignableOnlyFact: true, undo: true });
    } catch (err) {
      await prisma.urgentResponseAction.updateMany({ where: { id: row.id }, data: { undoneAt: null, undoneBy: null } }).catch(() => {});
      logger.warn('Urgent response: undo failed', { ticketId: ticket.id, workspaceId: row.workspaceId, actionId: row.id, error: err.message });
      throw new ConflictError(`It could not be moved back to ${row.fromName || 'that person'}: ${err.message}`);
    }

    const ctx = { workspaceId: row.workspaceId, now, shadow: false };
    const back = who(row.fromTechnicianId, row.fromName);
    await this._record(ctx, {
      ticket,
      layer: 'undo',
      action: 'undone',
      from: who(row.toTechnicianId, row.toName),
      to: back,
      sentence: sentenceFor('undone', { to: back.name, actor: actor?.name || actor?.email }),
      details: { by },
      undoOfId: row.id,
    });
    // The owner on the row is the person it went back to, so the next sweep sees nothing new.
    await soft(() => this._setClock(ctx, ticket.id, this._stoppedData(ctx, { ownerId: row.fromTechnicianId, reason: 'undone' })));
    return this._item({ ...row, undoneAt: now, undoneBy: by }, { ...ticket, assignedTechId: row.fromTechnicianId });
  }

  // ---- preview ---------------------------------------------------------------

  /**
   * What a draft of the settings would have done over the last `days` days —
   * an ESTIMATE replayed from history with today's team, shifts and owners:
   *   assign: auto-assigned runs whose person was not at work when decided;
   *   raise:  priority raises into scope whose owner was not at work;
   *   clock:  tickets in scope with no agent entry within the notify / move minutes.
   * Bounded reads, one after the other. Only a bad draft throws (ValidationError).
   * @returns {{ days, estimate: true, assign: { redirected, held }, raise: { moved, told },
   *   clock: { teamTold, moved, coordinator }, inScopeTickets }}
   */
  async preview(workspaceId, draft = {}, { days = 30, now = new Date() } = {}) {
    const ws = Number(workspaceId);
    const span = Math.min(Math.max(Number(days) || 30, 1), 90);
    const saved = await settingsService.getSettings(ws, { suggest: false });
    if (saved.unreadable) throw new Error('The urgent response settings could not be read just now. Try again in a moment.');
    const settings = normalizeSettings({ ...saved, ...(draft && typeof draft === 'object' ? draft : {}) });
    const errors = validateSettings(settings);
    if (errors.length) throw new ValidationError(errors[0], errors);

    const out = {
      days: span, estimate: true, assign: { redirected: 0, held: 0 }, raise: { moved: 0, told: 0 }, clock: { teamTold: 0, moved: 0, coordinator: 0 }, inScopeTickets: 0,
    };
    const since = new Date(now.getTime() - span * DAY_MS);
    const section = async (name, fn) => {
      try {
        await fn();
      } catch (err) {
        logger.warn(`Urgent response: preview of "${name}" skipped for workspace ${ws}: ${err.message}`);
      }
    };
    let ctx = null;
    await section('context', async () => {
      ctx = await this._context(ws, now, { mode: 'observe', settings, leaveFrom: since });
      ctx.openStatuses = await this._openStatuses(ws);
    });
    if (!ctx) return out;

    // Was anybody at work at an instant? Answered once per quarter of an hour.
    const somebody = new Map();
    // The assign and raise layers only count people with enough shift left (QA 12-17).
    const minShiftLeft = this._minShiftLeft(settings);
    const anyoneElseAtWork = (at, exceptId, grace = 0) => {
      const key = `${Math.floor(at.getTime() / (15 * MINUTE_MS))}:${exceptId}:${grace}`;
      if (!somebody.has(key)) somebody.set(key, ctx.technicians.some((t) => t.id !== exceptId && this._state(ctx, t, at, grace, minShiftLeft).atWork));
      return somebody.get(key);
    };
    const ticketsById = async (ids, select) => {
      const map = new Map();
      for (let i = 0; i < ids.length; i += PREVIEW_CHUNK) {
        const chunk = ids.slice(i, i + PREVIEW_CHUNK);
        const rows = await prisma.ticket.findMany({ where: { id: { in: chunk }, workspaceId: ws }, select, take: chunk.length });
        for (const r of rows) map.set(r.id, r);
      }
      return map;
    };

    await section('in scope', async () => {
      if (!ctx.scope.length) return;
      out.inScopeTickets = await prisma.ticket.count({ where: this._inScopeWhere(ctx) });
    });

    if (settings.assignEnabled) {
      await section('assign', async () => {
        const runs = await prisma.assignmentPipelineRun.findMany({
          where: { workspaceId: ws, decision: 'auto_assigned', decidedAt: { gte: since }, assignedTechId: { not: null } },
          select: { id: true, ticketId: true, assignedTechId: true, decidedAt: true },
          orderBy: { id: 'desc' },
          take: PREVIEW_ROWS,
        });
        const tickets = await ticketsById(uniq(runs.map((r) => r.ticketId)), { id: true, priority: true, assessedPriorityId: true });
        for (const run of runs) {
          const t = tickets.get(run.ticketId);
          const priority = [1, 2, 3, 4].includes(Number(t?.assessedPriorityId)) ? Number(t.assessedPriorityId) : Number(t?.priority);
          if (!settings.assignPriorities.includes(priority) || !run.decidedAt) continue;
          const tech = await this._person(ctx, run.assignedTechId);
          // Somebody who has left since says nothing about the rule.
          if (!tech || (!tech.isActive && !tech.assignableOnly)) continue;
          if (this._state(ctx, tech, run.decidedAt, settings.assignGraceMinutes, minShiftLeft).atWork) continue;
          if (anyoneElseAtWork(run.decidedAt, run.assignedTechId, settings.assignGraceMinutes)) out.assign.redirected += 1;
          else out.assign.held += 1;
        }
      });
    }

    if (settings.raiseEnabled) {
      await section('raise', async () => {
        const events = await prisma.ticketPriorityEvent.findMany({
          where: { workspaceId: ws, detectedAt: { gte: since }, toPriorityId: { in: settings.raisePriorities } },
          select: { ticketId: true, fromPriorityId: true, toPriorityId: true, detectedAt: true },
          orderBy: { detectedAt: 'desc' },
          take: PREVIEW_ROWS,
        });
        const raises = events.filter((e) => !settings.raisePriorities.includes(e.fromPriorityId));
        const tickets = await ticketsById(uniq(raises.map((e) => e.ticketId)), { id: true, assignedTechId: true, isSelfPicked: true });
        for (const event of raises) {
          const t = tickets.get(event.ticketId);
          if (!t?.assignedTechId) continue;
          const owner = await this._person(ctx, t.assignedTechId);
          if (!owner || (!owner.isActive && !owner.assignableOnly)) continue;
          if (this._state(ctx, owner, event.detectedAt, settings.assignGraceMinutes).atWork) continue;
          const tellOnly = (settings.raiseManualAction === 'notify' && t.isSelfPicked) || !anyoneElseAtWork(event.detectedAt, t.assignedTechId);
          if (tellOnly) out.raise.told += 1;
          else out.raise.moved += 1;
        }
      });
    }

    if (settings.clockEnabled) {
      await section('clock', async () => {
        const tickets = await prisma.ticket.findMany({
          where: { workspaceId: ws, priority: { in: settings.clockPriorities }, assignedAt: { gte: since }, assignedTechId: { not: null } },
          select: { id: true, createdAt: true, assignedAt: true, resolvedAt: true, closedAt: true },
          orderBy: { id: 'desc' },
          take: PREVIEW_ROWS,
        });
        const firstTouch = new Map();
        const ids = tickets.map((t) => t.id);
        const startOf = new Map(tickets.map((t) => [t.id, new Date(t.assignedAt || t.createdAt)]));
        for (let i = 0; i < ids.length; i += PREVIEW_THREAD_CHUNK) {
          const chunk = ids.slice(i, i + PREVIEW_THREAD_CHUNK);
          const entries = await prisma.ticketThreadEntry.findMany({
            where: {
              ticketId: { in: chunk },
              occurredAt: { gte: since },
              OR: [{ authorType: 'agent' }, { authorType: null, eventType: { in: FS_AGENT_EVENT_TYPES } }],
            },
            select: { ticketId: true, occurredAt: true },
            orderBy: { occurredAt: 'asc' },
            take: PREVIEW_ROWS,
          });
          for (const e of entries) {
            if (firstTouch.has(e.ticketId) || e.occurredAt.getTime() <= startOf.get(e.ticketId).getTime()) continue;
            firstTouch.set(e.ticketId, e.occurredAt);
          }
        }
        const opts = { workspaceId: ws, calendar: ctx.calendar };
        for (const t of tickets) {
          const start = startOf.get(t.id);
          const ended = [firstTouch.get(t.id), t.resolvedAt, t.closedAt, now].filter(Boolean).map((d) => new Date(d).getTime());
          const until = Math.min(...ended);
          const notifyAt = await businessCalendarService.addBusinessMinutes(start, settings.clockNotifyMinutes, opts);
          if (until < notifyAt.getTime()) continue;
          out.clock.teamTold += 1;
          for (let move = 1; move <= settings.maxMoves + 1; move++) {
            const moveAt = await businessCalendarService.addBusinessMinutes(start, settings.clockMoveMinutes * move, opts);
            if (until < moveAt.getTime()) break;
            if (move > settings.maxMoves) out.clock.coordinator += 1;
            else out.clock.moved += 1;
          }
        }
      });
    }
    return out;
  }
}

const urgentResponseService = new UrgentResponseService();
export default urgentResponseService;
export { UrgentResponseService, ACTOR as URGENT_RESPONSE_ACTOR };
