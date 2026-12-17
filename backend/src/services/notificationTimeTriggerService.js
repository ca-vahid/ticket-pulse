import prisma from './prisma.js';
import logger from '../utils/logger.js';
import statusService from './statusService.js';
import { TIME_TRIGGER_EVENT_TYPES } from './notificationWorkflowDefinition.js';
import { emitTicketEvent } from './ticketLifecycleNotificationService.js';

const TICK_INTERVAL_MS = Number(process.env.NOTIFICATION_TIME_TRIGGER_INTERVAL_MS) || 5 * 60 * 1000;
const MAX_TICKETS_PER_WORKFLOW_TICK = 200;
// "Check who owes the next step" (review I2, 10 Dec 2026): new model calls per
// pass across all requester-silent workflows; the rest wait for the next pass.
const NEXT_STEP_CALLS_PER_PASS = 10;
// Scan health (17 Dec 2026): a per-workflow scan error is logged at most once
// an hour per workflow, and every workflow's last scan (tickets due, runs
// started, last error) is kept in app_settings for the workflow watch, which
// flags a time-trigger workflow that has had tickets due but no run for 48 h.
export const SCAN_ERROR_LOG_EVERY_MS = 60 * 60 * 1000;
export const SCAN_HEALTH_PERSIST_EVERY_MS = 60 * 60 * 1000;
export const SCAN_HEALTH_KEY = 'time_trigger_scan_health';
// A publish that stamped enabledAt on a workflow that already ran live within
// this window before it was a republish, not a switch-on (see
// _statusClockEnabledAt).
const REPUBLISH_LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000;
// The who-owes answers that mean "could not tell" (the reminder goes out).
const NEXT_STEP_FAIL_OPEN_VIA = new Set(['timeout', 'fallback', 'error']);
// Phase 8b: status scopes resolve per workspace through the registry —
// CRITICAL for custom statuses: a ticket sitting in an Open-base custom
// status ("In triage") must keep its SLA pre-breach/breach triggers alive,
// and a Pending-base one must keep aging. Every scan below is already
// per-workflow (which carries workspaceId), so the lookup is per-workspace
// by construction and served from the 60s statusService cache.
// Task due reminders (QA 08-04 #8b): the longest "notify before" preset bounds
// the scan's look-ahead; the grace window lets a reminder that elapsed while
// the worker was down still go out up to 60 minutes PAST the due time (same
// catch-up budget processScheduled uses) — "it's due / just came due" is still
// actionable then, while a stale "due soon" hours later would be noise.
const TASK_REMINDER_MAX_MINUTES = 120;
const TASK_REMINDER_GRACE_MINUTES = 60;
const MAX_TASK_REMINDERS_PER_TICK = 200;

/**
 * Time-based workflow triggers: ticket.aging / ticket.unassigned_for /
 * ticket.sla_pre_breach / ticket.sla_breach. Event workflows fire when
 * something HAPPENS; these fire when something DOESN'T (nobody picked the
 * ticket up, nobody resolved it, the SLA clock ran down).
 *
 * Same start/stop worker pattern as mirrorService. Each tick scans candidate
 * tickets per enabled time-trigger workflow and dispatches through
 * emitTicketEvent with `onlyWorkflowId` — thresholds (agingHours,
 * preBreachMinutes) are per-workflow trigger-node config, so a shared event
 * type must not fan out to sibling workflows with different thresholds.
 *
 * Idempotency: dedupe stamps are stable per (ticket, threshold[, dueBy]), so
 * the engine's run-level dedupe fires each workflow once per ticket per
 * threshold crossing. A dueBy change re-arms the SLA triggers (correct — the
 * deadline moved). Republishing a workflow re-arms everything (dedupe keys
 * include the version); documented behavior. Exception (10 Dec 2026,
 * review I1): `ticket.requester_silent_for` scans leave out a stamp this
 * workflow fired for under ANY version, so a republish (to change "Check who
 * owes the next step", say) never re-reminds a requester for the same agent
 * reply or status entry.
 */
class NotificationTimeTriggerService {
  constructor() {
    this._timer = null;
    this._ticking = false;
    this._health = new Map(); // workflowId -> last scan (see scanHealth)
    this._errorLoggedAt = new Map(); // workflowId -> ms of the last logged scan error
    this._healthPersistedAt = 0;
    this._healthDirty = false;
    this._republishMemo = new Map(); // `${workflowId}:${enabledAt ms}` -> Date | null
  }

  /** The last scan of every time-trigger workflow this instance saw: { [workflowId]: {...} }. */
  scanHealth() {
    return Object.fromEntries([...this._health.entries()].map(([id, h]) => [id, { ...h }]));
  }

  _recordScan(workflow, { due = 0, dispatched = 0 } = {}, now = new Date()) {
    const prev = this._health.get(workflow.id) || {};
    const at = now.toISOString();
    this._health.set(workflow.id, {
      ...prev,
      workflowId: workflow.id,
      workspaceId: workflow.workspaceId,
      triggerType: workflow.triggerType,
      lastScanAt: at,
      due,
      dispatched,
      ...(due > 0 ? { lastDueAt: at } : {}),
      ...(dispatched > 0 ? { lastDispatchAt: at } : {}),
      lastOk: true,
    });
  }

  /**
   * A scan that failed for one workflow: logged at most once an hour per
   * workflow (with its id), and recorded for the workflow watch. Never silent.
   */
  _recordScanError(workflow, err, now = new Date()) {
    const prev = this._health.get(workflow.id) || {};
    const message = String(err?.message || err || 'unknown error').slice(0, 300);
    this._health.set(workflow.id, {
      ...prev,
      workflowId: workflow.id,
      workspaceId: workflow.workspaceId,
      triggerType: workflow.triggerType,
      lastScanAt: now.toISOString(),
      lastOk: false,
      lastError: message,
      lastErrorAt: now.toISOString(),
      errorCount: (Number(prev.errorCount) || 0) + 1,
    });
    const last = this._errorLoggedAt.get(workflow.id) || 0;
    if (now.getTime() - last >= SCAN_ERROR_LOG_EVERY_MS) {
      this._errorLoggedAt.set(workflow.id, now.getTime());
      this._healthDirty = true;
      logger.warn(`Time-trigger workflow ${workflow.id} (${workflow.triggerType}, workspace ${workflow.workspaceId}) scan failed — it starts no runs until this is fixed: ${message}`);
    }
  }

  /** Keep the scan health in app_settings (hourly, or right after a newly logged error). Never throws. */
  async _persistHealth(now = new Date()) {
    if (!this._healthDirty && now.getTime() - this._healthPersistedAt < SCAN_HEALTH_PERSIST_EVERY_MS) return false;
    if (!this._health.size) return false;
    this._healthPersistedAt = now.getTime();
    this._healthDirty = false;
    try {
      const value = JSON.stringify({ at: now.toISOString(), workflows: this.scanHealth() });
      await prisma.appSettings.upsert({
        where: { key: SCAN_HEALTH_KEY },
        update: { value },
        create: { key: SCAN_HEALTH_KEY, value, description: 'Time-trigger workflows: last scan per workflow (tickets due, runs started, last error), for the workflow watch.' },
      });
      return true;
    } catch (err) {
      logger.debug?.(`Time-trigger scan health not saved (non-fatal): ${err.message}`);
      return false;
    }
  }

  isEnabled() {
    return process.env.NOTIFICATION_TIME_TRIGGERS_ENABLED !== 'false';
  }

  start() {
    if (this._timer || !this.isEnabled()) return;
    this._timer = setInterval(() => {
      this.tick().catch((err) => logger.warn(`Time-trigger tick failed (non-fatal): ${err.message}`));
      this.processScheduled().catch((err) => logger.warn(`Scheduled-workflow sweep failed (non-fatal): ${err.message}`));
      this.scanTaskReminders().catch((err) => logger.warn(`Task-reminder scan failed (non-fatal): ${err.message}`));
      this.scanApprovalQuestionReminders().catch((err) => logger.warn(`Approval question reminder scan failed (non-fatal): ${err.message}`));
      this.resumeDueRuns().catch(() => {});
    }, TICK_INTERVAL_MS);
    this._timer.unref?.();
    logger.info(`Notification time-trigger worker started (every ${Math.round(TICK_INTERVAL_MS / 1000)}s)`);
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  async tick() {
    if (this._ticking || !this.isEnabled()) return { skipped: true };
    this._ticking = true;
    // One budget of who-owes model calls for the whole pass.
    this._passGuardBudget = { calls: NEXT_STEP_CALLS_PER_PASS };
    try {
      const workflows = await prisma.notificationWorkflow.findMany({
        where: {
          isEnabled: true,
          archivedAt: null,
          publishedVersion: { gt: 0 },
          triggerType: { in: TIME_TRIGGER_EVENT_TYPES },
        },
        select: {
          id: true,
          workspaceId: true,
          triggerType: true,
          publishedDefinition: true,
          // QA 11-30: the requester-silent status clock's floor and the
          // dedupe key's version (already-fired tickets leave the scan).
          publishedVersion: true,
          enabledAt: true,
          // 17 Dec 2026: an enabledAt a publish stamped (equal to
          // lastPublishedAt) may be a republish, not a switch-on.
          lastPublishedAt: true,
          // Fix round 2 (I-A): a mock-mode workflow's runs are dry runs; the
          // "who owes the next step" check must never act for them.
          mockModeEnabled: true,
        },
      });
      if (workflows.length === 0) return { workflows: 0, dispatched: 0 };

      let dispatched = 0;
      for (const workflow of workflows) {
        const stats = { due: 0, dispatched: 0 };
        try {
          const count = await this._processWorkflow(workflow, stats);
          dispatched += count;
          this._recordScan(workflow, { due: stats.due, dispatched: count });
        } catch (err) {
          this._recordScanError(workflow, err);
        }
      }
      await this._persistHealth();
      return { workflows: workflows.length, dispatched };
    } finally {
      this._ticking = false;
    }
  }

  /**
   * Scheduled (ticketless) workflows: fire once per configured slot in the
   * workspace timezone with a digest context. The run-level dedupe (stamp =
   * the slot itself) makes repeated ticks and the 60-min catch-up window
   * idempotent — a restart never double-sends and never misses a recent slot.
   */
  async processScheduled() {
    const CATCHUP_MINUTES = 60;
    const workflows = await prisma.notificationWorkflow.findMany({
      where: {
        isEnabled: true,
        archivedAt: null,
        publishedVersion: { gt: 0 },
        triggerType: 'schedule.time',
      },
      select: { id: true, workspaceId: true, publishedDefinition: true },
    });
    if (workflows.length === 0) return { scheduled: 0, fired: 0 };

    const workspaceIds = [...new Set(workflows.map((w) => w.workspaceId))];
    const workspaces = await prisma.workspace.findMany({
      where: { id: { in: workspaceIds } },
      select: { id: true, name: true, defaultTimezone: true },
    });
    const workspaceById = new Map(workspaces.map((w) => [w.id, w]));

    let fired = 0;
    for (const workflow of workflows) {
      try {
        const workspace = workspaceById.get(workflow.workspaceId);
        if (!workspace) continue;
        const config = this._triggerConfig(workflow);
        const timezone = workspace.defaultTimezone || 'America/Vancouver';
        const nowInTz = zonedNowParts(timezone);
        const [hh, mm] = String(config.time || '08:00').split(':').map(Number);
        const slotMinutes = hh * 60 + mm;
        const frequency = config.frequency || 'daily';
        if (frequency === 'weekly' && nowInTz.weekday !== Number(config.weekday || 1)) continue;
        const sinceSlot = nowInTz.minutesOfDay - slotMinutes;
        if (sinceSlot < 0 || sinceSlot > CATCHUP_MINUTES) continue;

        const stamp = `schedule:${nowInTz.date}T${String(config.time || '08:00')}`;
        const digest = await this._digestFor(workflow.workspaceId);
        const eventContext = {
          event: {
            type: 'schedule.time',
            source: 'time_trigger',
            occurredAt: new Date().toISOString(),
            dedupeStamp: stamp,
            notificationFingerprint: `wf:${workflow.workspaceId}:schedule.time:${workflow.id}:${stamp}`,
          },
          workspace: { id: workspace.id, name: workspace.name, timezone },
          ticket: null,
          requester: null,
          assignedAgent: null,
          previousAgent: null,
          digest,
        };
        const { default: engine } = await import('./notificationWorkflowEngine.js');
        const result = await engine.executeForEvent(eventContext, {
          triggerSource: 'time_trigger',
          onlyWorkflowId: workflow.id,
        });
        if (result?.status === 'completed' && (result.workflowCount || 0) > 0) fired += 1;
      } catch (err) {
        logger.warn(`Scheduled workflow ${workflow.id} failed (non-fatal): ${err.message}`);
      }
    }
    return { scheduled: workflows.length, fired };
  }

  /** Workspace digest stats for scheduled emails ({{ digest.* }} in templates). */
  async _digestFor(workspaceId) {
    const now = new Date();
    const endOfDay = new Date(now); endOfDay.setHours(23, 59, 59, 999);
    const openWhere = {
      workspaceId,
      status: { in: await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']) },
      isNoise: false,
      parkedUntil: null, // parked tickets wait on purpose
    };
    const [openCount, unassignedCount, overdueCount, dueTodayCount, oldest] = await Promise.all([
      prisma.ticket.count({ where: openWhere }),
      prisma.ticket.count({ where: { ...openWhere, assignedTechId: null } }),
      prisma.ticket.count({ where: { ...openWhere, dueBy: { lt: now } } }),
      prisma.ticket.count({ where: { ...openWhere, dueBy: { gte: now, lte: endOfDay } } }),
      prisma.ticket.findMany({
        where: openWhere,
        orderBy: { createdAt: 'asc' },
        take: 8,
        select: {
          id: true, subject: true, status: true, createdAt: true,
          nativeNumber: true, freshserviceTicketId: true, origin: true,
          assignedTech: { select: { name: true } },
        },
      }),
    ]);
    return {
      openCount,
      unassignedCount,
      overdueCount,
      dueTodayCount,
      oldestOpen: oldest.map((t) => ({
        ref: t.origin === 'ticketpulse' && t.nativeNumber ? `TP-${t.nativeNumber}` : `#${t.freshserviceTicketId || t.id}`,
        subject: t.subject || '(no subject)',
        status: t.status,
        assignee: t.assignedTech?.name || 'Unassigned',
        ageDays: Math.floor((now.getTime() - new Date(t.createdAt).getTime()) / 86400000),
      })),
    };
  }

  /**
   * Task due reminders (QA 08-04 #8b) — same 5-minute cadence as the SLA
   * pre-breach trigger, same idempotency shape (a per-row stamp instead of the
   * engine's dedupe): tasks with a due time, a notify-before setting, an
   * assignee, and no reminder sent yet get an email once `now >= dueAt −
   * remindBeforeMinutes`, up to TASK_REMINDER_GRACE_MINUTES past due.
   *
   * Only TP-owned rows (origin='ticketpulse') are scanned — FS-born/shadow
   * rows carry FreshService's own notify_before and FS owns notifications
   * there (see ticketTaskService.sendDueReminder for the full rule).
   */
  async scanTaskReminders() {
    if (!this.isEnabled()) return { skipped: true };
    const now = new Date();
    const candidates = await prisma.ticketTask.findMany({
      where: {
        origin: 'ticketpulse',
        status: { not: 'done' },
        // An unassigned task belongs to the ticket owner (Simorgh B7) — the
        // owner lookup happens in sendDueReminder.
        remindBeforeMinutes: { not: null },
        reminderSentAt: null,
        // Widest possible window: earliest interesting dueAt is grace-minutes
        // ago; latest is the longest preset ahead. The per-row threshold
        // (dueAt − remindBeforeMinutes) is checked below.
        dueAt: {
          gte: new Date(now.getTime() - TASK_REMINDER_GRACE_MINUTES * 60 * 1000),
          lte: new Date(now.getTime() + TASK_REMINDER_MAX_MINUTES * 60 * 1000),
        },
      },
      select: {
        id: true, title: true, description: true, status: true, origin: true,
        dueAt: true, remindBeforeMinutes: true, reminderSentAt: true,
        assignedTech: { select: { id: true, name: true, email: true } },
        ticket: { select: { id: true, workspaceId: true, origin: true, subject: true, nativeNumber: true, freshserviceTicketId: true, assignedTech: { select: { id: true, name: true, email: true } } } },
      },
      orderBy: { dueAt: 'asc' },
      take: MAX_TASK_REMINDERS_PER_TICK,
    });

    let sent = 0;
    if (candidates.length > 0) {
      const { default: ticketTaskService } = await import('./ticketTaskService.js');
      for (const task of candidates) {
        const remindAt = new Date(task.dueAt).getTime() - task.remindBeforeMinutes * 60 * 1000;
        if (now.getTime() < remindAt) continue; // not inside its window yet
        try {
          if (await ticketTaskService.sendDueReminder(task)) sent += 1;
        } catch (err) {
          logger.warn(`Task reminder for task ${task.id} failed (non-fatal): ${err.message}`);
        }
      }
    }
    return { candidates: candidates.length, sent };
  }

  /**
   * QA 12-01: unanswered approval questions are sent again to the people
   * asked (e-mail + Teams), on business-day mornings, at most 3 times. Rides
   * this worker's cadence; see approvalQuestionService.sweepQuestionReminders.
   */
  async scanApprovalQuestionReminders() {
    // APPROVAL_QUESTION_REMINDERS_ENABLED=false turns only this sweep off.
    if (!this.isEnabled() || process.env.APPROVAL_QUESTION_REMINDERS_ENABLED === 'false') return { skipped: true };
    const { sweepQuestionReminders } = await import('./approvalQuestionService.js');
    return sweepQuestionReminders();
  }

  /** Delay-node resume rides the same tick cadence as the time triggers. */
  async resumeDueRuns() {
    try {
      const { resumeWaitingRuns } = await import('./notificationWorkflowEngine.js');
      return await resumeWaitingRuns();
    } catch (err) {
      logger.warn(`Workflow delay-resume sweep failed (non-fatal): ${err.message}`);
      return { due: 0, resumed: 0 };
    }
  }

  /**
   * Stamp each candidate with `unassignedSince` and drop the ones that were
   * released more recently than the threshold. ONE grouped query for the
   * whole batch (<= MAX_TICKETS_PER_WORKFLOW_TICK ids), not one per ticket.
   * A partial/absent activity table degrades to createdAt rather than
   * silencing the trigger.
   */
  async _withUnassignedSince(tickets, cutoff) {
    if (tickets.length === 0) return tickets;
    let latestByTicket = new Map();
    try {
      const rows = await Promise.resolve().then(() => prisma.ticketActivity.groupBy({
        by: ['ticketId'],
        where: { ticketId: { in: tickets.map((t) => t.id) }, activityType: 'assigned' },
        _max: { performedAt: true },
      }));
      latestByTicket = new Map((rows || []).map((r) => [r.ticketId, r._max?.performedAt]).filter(([, at]) => at));
    } catch (err) {
      logger.warn(`Unassigned-since lookup failed, falling back to createdAt (non-fatal): ${err.message}`);
    }
    const out = [];
    for (const ticket of tickets) {
      const released = latestByTicket.get(ticket.id);
      const since = released && new Date(released) > new Date(ticket.createdAt)
        ? new Date(released)
        : new Date(ticket.createdAt);
      if (since <= cutoff) out.push({ ...ticket, unassignedSince: since });
    }
    return out;
  }

  /**
   * QA 09-18 #5 — "the requester has gone quiet". One indexed query per
   * workflow per tick: tickets in the chosen statuses whose LATEST public
   * message is an agent's and older than N hours. The dedupe stamp is that
   * agent message's id, so a workflow fires once per agent reply: a newer
   * agent reply restarts the clock, a requester reply stops it (the latest
   * message is theirs, so the ticket drops out of the scan). Nothing is
   * parked, nothing polls per ticket — FreshService's supervisor rule without
   * the supervisor.
   *
   * Trigger config: silentHours (default 72), statusBase 'Pending' (default)
   * | 'Open' | 'any' (both), statuses [] (explicit names win over the base).
   *
   * QA 11-30 #1: "Counts from our last reply, or from when the ticket was set
   * to Pending if we haven't replied." A Pending-base ticket whose latest
   * public message is NOT ours (only private notes since the requester
   * wrote, or no public message at all) counts from when it entered its
   * current status — stamp `silent:<h>h:status:<activityId>`, once per
   * status entry, and only for entries at or after max(app_settings
   * backlog-guard moment, workflow.enabledAt): older entries never get this
   * clock. See ticketReplyClockService.requesterSilentStatusCandidates.
   */
  async _processRequesterSilent(workflow, config, now, stats = {}) {
    const silentHours = Math.max(1, Number(config.silentHours) || 72);
    const cutoff = new Date(now.getTime() - silentHours * 3600 * 1000);
    const explicit = (Array.isArray(config.statuses) ? config.statuses : []).map((s) => String(s || '').trim()).filter(Boolean);
    const base = config.statusBase === 'Open' ? 'Open' : config.statusBase === 'any' ? ['Open', 'Pending'] : 'Pending';
    const statuses = explicit.length ? explicit : await statusService.statusNamesForBase(workflow.workspaceId, base);
    const clockService = await import('./ticketReplyClockService.js');
    // Lets each scan leave out tickets this workflow already fired for
    // (review I1, 10 Dec 2026: across published versions — the stamp is
    // unique per agent reply / status entry, so a republish never re-sends).
    const run = { workflowId: workflow.id, workflowVersion: workflow.publishedVersion ?? null, silentHours, anyVersion: true };
    // strict: a failed scan throws to tick(), which logs and records it per
    // workflow (17 Dec 2026) instead of reading as "nobody is silent".
    const found = await clockService.requesterSilentCandidates(workflow.workspaceId, { statuses, cutoff, limit: MAX_TICKETS_PER_WORKFLOW_TICK, run, strict: true });
    // QA 12-01 #2: the reply clock starts at the later of our last public
    // reply and the moment the ticket entered its current status (the scan
    // hands back silentSince); the stamp stays the reply's, so nothing that
    // already fired fires again.
    const replySince = (c) => new Date(c.silentSince || c.lastAgentReplyAt);
    const candidates = await this._dueByClock(workflow.workspaceId, config.clock, found, silentHours, replySince, now);
    const items = [];
    const fired = new Set();
    for (const c of candidates) {
      fired.add(c.ticketId);
      const since = replySince(c);
      items.push({
        ticketId: c.ticketId,
        stamp: `silent:${silentHours}h:${c.lastAgentEntryId}`,
        // What the silence counts from at the earliest: a reminder held for
        // it shows as a follow_up_nudge row after this moment.
        clockStart: new Date(c.lastAgentReplyAt || since),
        extra: {
          thresholdHours: silentHours,
          // 'agent_reply' | 'status_entered' (re-entered the status after our reply)
          clockFrom: c.clockFrom === 'status_entered' ? 'status_entered' : 'agent_reply',
          lastAgentReplyAt: new Date(c.lastAgentReplyAt).toISOString(),
          statusEnteredAt: c.statusEnteredAt ? new Date(c.statusEnteredAt).toISOString() : null,
          silentSince: since.toISOString(),
          silentForMs: now.getTime() - since.getTime(),
        },
      });
    }

    // QA 11-30 #1 — Pending-base tickets we never publicly answered since
    // the requester last wrote count from when they ENTERED the status.
    // Once per status entry, and only for entries at or after the floor:
    // the later of the global backlog-guard moment and this workflow's
    // enabledAt, so neither the deploy nor switching a workflow on later
    // fires the tickets already waiting (they keep today's behaviour).
    const pendingStatuses = [];
    for (const name of statuses) {
      if ((await statusService.resolveBaseStatus(workflow.workspaceId, name)) === 'Pending') pendingStatuses.push(name);
    }
    if (pendingStatuses.length && typeof clockService.requesterSilentStatusCandidates === 'function') {
      const globalFloor = typeof clockService.silenceStatusFallbackSince === 'function'
        ? await clockService.silenceStatusFallbackSince(now)
        : now;
      // 17 Dec 2026: a republish is not a switch-on — the floor ignores an
      // enabledAt that a publish of an already-live workflow stamped.
      const fallbackSince = statusClockFloor(globalFloor, await this._statusClockEnabledAt(workflow), now);
      const byStatus = await clockService.requesterSilentStatusCandidates(workflow.workspaceId, {
        statuses: pendingStatuses, cutoff, fallbackSince, limit: MAX_TICKETS_PER_WORKFLOW_TICK, run, strict: true,
      });
      const statusDue = await this._dueByClock(workflow.workspaceId, config.clock, byStatus || [], silentHours, (c) => new Date(c.silentSince), now);
      for (const c of statusDue) {
        if (fired.has(c.ticketId)) continue;
        fired.add(c.ticketId);
        items.push({
          ticketId: c.ticketId,
          stamp: `silent:${silentHours}h:status:${c.statusActivityId}`,
          clockStart: new Date(c.statusEnteredAt || c.silentSince),
          extra: {
            thresholdHours: silentHours,
            clockFrom: 'status_entered',
            lastAgentReplyAt: null,
            statusEnteredAt: new Date(c.statusEnteredAt).toISOString(),
            silentSince: new Date(c.silentSince).toISOString(),
            silentForMs: now.getTime() - new Date(c.silentSince).getTime(),
          },
        });
      }
    }
    stats.due = 0;
    if (!items.length) return 0;

    // Review C1 (10 Dec 2026): a requester-silent workflow that CLOSES or
    // RESOLVES never closes a ticket whose reminder the "who owes the next
    // step" check held back (the team owes the requester, and no reminder
    // went out). Unreadable → not closed this pass (it is not marked fired,
    // so a later pass looks again).
    let eligible = items;
    if (await this._closesTicket(workflow)) {
      eligible = [];
      for (const item of items) {
        const held = await this._reminderHeld(item.ticketId, item.clockStart);
        if (held === false) eligible.push(item);
        else logger.info(`Requester-silent workflow ${workflow.id} does not close ticket ${item.ticketId}: ${held === null ? 'whether its reminder was held could not be read' : 'its reminder was held back (the team owes the next step)'}`);
      }
    }
    // Fix round 2 (I-A): a reminder this workflow already HELD for a stamp
    // stays held. When the engine wrote no run row for it (variant routing
    // suppressed it, a higher-priority workflow stopped it), the scan still
    // returns the ticket every pass; it is not asked, nudged or fired again.
    eligible = await this._withoutHeldStamps(workflow, config, eligible);
    // What the workflow watch reads as "tickets due": the ones this pass
    // means to run for (held ones left out on purpose are not "due").
    stats.due = eligible.length;
    // "Check who owes the next step" (off unless switched on): the answers
    // for this pass, capped and a few at a time (review I2).
    const guards = await this._nextStepGuards(workflow, config, eligible);
    this._warnUnanswered(workflow, guards);

    let dispatched = 0;
    for (const item of eligible) {
      const guard = guards.get(item.stamp) || null;
      // Past this pass's cap: the ticket waits for the next pass (not fired, so it is picked again).
      if (guard?.deferred) continue;
      const before = guard ? await this._beforeNextStepEmit(workflow, item.ticketId, guard, item.stamp) : null;
      const result = await emitTicketEvent(workflow.triggerType, item.ticketId, {
        source: 'time_trigger',
        dedupeStamp: item.stamp,
        extra: { ...item.extra, ...(before?.eventFacts ? { nextStep: before.eventFacts } : {}) },
        onlyWorkflowId: workflow.id,
      });
      if (guard && before?.eventFacts) await this._afterNextStepGuard(workflow, item.ticketId, guard, result, item.stamp);
      if (result?.status === 'completed' && (result.workflowCount || 0) > 0) dispatched += 1;
    }
    return dispatched;
  }

  /**
   * The switch-on moment the status clock's backlog floor uses (17 Dec 2026).
   * Before 4.4.82 every publish stamped enabledAt = publishedAt, also on a
   * workflow that was already on; flipping "Check who owes the next step"
   * (a republish) therefore moved IT's reminder floor to 11 Dec and every
   * ticket already waiting in Pending Response silently fell out of the
   * reminder for good, while the 96 h close (not republished) still closed
   * them. An enabledAt equal to lastPublishedAt on a workflow that made a
   * live run in the REPUBLISH_LOOKBACK_MS before it is such a republish: the
   * floor falls back to the global backlog-guard moment (null here). A
   * workflow really switched on (setWorkflowEnabled, or a first publish)
   * keeps its own floor. A failed read keeps enabledAt (never back-dates).
   */
  async _statusClockEnabledAt(workflow) {
    const enabledAt = workflow?.enabledAt ? new Date(workflow.enabledAt) : null;
    if (!enabledAt || Number.isNaN(enabledAt.getTime())) return workflow?.enabledAt ?? null;
    const published = workflow?.lastPublishedAt ? new Date(workflow.lastPublishedAt) : null;
    if (!published || Number.isNaN(published.getTime()) || Math.abs(published.getTime() - enabledAt.getTime()) > 1000) return enabledAt;
    const key = `${workflow.id}:${enabledAt.getTime()}`;
    if (this._republishMemo.has(key)) return this._republishMemo.get(key);
    let value = enabledAt;
    try {
      const earlier = await prisma.notificationWorkflowRun.findFirst({
        where: {
          workflowId: Number(workflow.id),
          executionMode: 'live',
          startedAt: { lt: enabledAt, gte: new Date(enabledAt.getTime() - REPUBLISH_LOOKBACK_MS) },
        },
        select: { id: true },
      });
      if (earlier) value = null;
    } catch (err) {
      logger.warn(`Time-trigger workflow ${workflow.id}: could not tell a republish from a switch-on, keeping enabledAt as the status-clock floor: ${err.message}`);
      return enabledAt;
    }
    this._republishMemo.set(key, value);
    if (this._republishMemo.size > 500) this._republishMemo.delete(this._republishMemo.keys().next().value);
    return value;
  }

  /**
   * "Check who owes the next step" fails open — never silently: one warn per
   * workflow per pass when answers timed out or failed (those reminders go
   * out as before).
   */
  _warnUnanswered(workflow, guards) {
    if (!guards?.size) return;
    const counts = {};
    for (const guard of guards.values()) {
      const via = guard?.judgement?.via;
      if (NEXT_STEP_FAIL_OPEN_VIA.has(via)) counts[via] = (counts[via] || 0) + 1;
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    if (!total) return;
    const detail = Object.entries(counts).map(([via, n]) => `${via} ×${n}`).join(', ');
    logger.warn(`Who-owes check could not answer for ${total} ticket(s) of workflow ${workflow.id} (${detail}); those reminders go out as before`);
  }

  /** Does this workflow close or resolve the ticket (an update step to a Resolved / Closed base)? */
  async _closesTicket(workflow) {
    const nodes = workflow?.publishedDefinition?.nodes || [];
    for (const n of nodes) {
      if (n?.type !== 'update_ticket') continue;
      const status = String(n.data?.setStatus || '').trim();
      if (!status) continue;
      if (/^(resolved|closed)$/i.test(status)) return true;
      const baseOf = await statusService.resolveBaseStatus(workflow.workspaceId, status).catch(() => null);
      if (baseOf === 'Resolved' || baseOf === 'Closed') return true;
    }
    return false;
  }

  /** Was the reminder for this silence held back? true / false; null when unreadable. */
  async _reminderHeld(ticketId, since) {
    try {
      const { default: followUpNudge } = await import('./followUpNudgeService.js');
      if (typeof followUpNudge.heldReminderSince !== 'function') return false;
      return await followUpNudge.heldReminderSince(ticketId, since);
    } catch (err) {
      logger.warn(`Held-reminder check failed for ticket ${ticketId}: ${err.message}`);
      return null;
    }
  }

  /**
   * 10 Dec 2026 — "Check who owes the next step" on a requester-silent
   * trigger (nextStepGuardRules): the answers for one pass, or an empty map
   * when the switch is off (no call, nothing changes). At most
   * NEXT_STEP_CALLS_PER_PASS new model calls a pass, a few at a time; a
   * ticket past the cap gets { deferred } and waits for the next pass.
   * Never throws: a failure leaves the reminder to go out as before.
   */
  async _nextStepGuards(workflow, config, items) {
    const mode = config?.nextStepCheck;
    if ((mode !== 'shadow' && mode !== 'live') || !items.length) return new Map();
    // Fix round 2 (I-A): a mock-mode workflow only ever makes dry runs, and
    // its runs are keyed apart, so its tickets come back every pass. The
    // check is not asked at all: no model call, no note, alert, draft or
    // history row — the mock run shows the reminder as it would run.
    if (workflow?.mockModeEnabled === true) return new Map();
    try {
      const { default: followUpNudge } = await import('./followUpNudgeService.js');
      if (!this._passGuardBudget) this._passGuardBudget = { calls: NEXT_STEP_CALLS_PER_PASS };
      return await followUpNudge.judgeBatch({
        workflow, config, items: items.map((i) => ({ ticketId: i.ticketId, stamp: i.stamp })), budget: this._passGuardBudget,
      });
    } catch (err) {
      logger.warn(`Who-owes checks skipped for workflow ${workflow.id} (the reminders go out): ${err.message}`);
      return new Map();
    }
  }

  /**
   * The items whose stamp this workflow has not held yet (fix round 2,
   * I-A). Only when the switch is on and not in mock mode; a read that
   * fails keeps every item (the per-stamp check in beforeReminderEmit still
   * stops a second history row).
   */
  async _withoutHeldStamps(workflow, config, items) {
    const mode = config?.nextStepCheck;
    if ((mode !== 'shadow' && mode !== 'live') || workflow?.mockModeEnabled === true || !items.length) return items;
    try {
      const { default: followUpNudge } = await import('./followUpNudgeService.js');
      if (typeof followUpNudge.heldStamps !== 'function') return items;
      const held = await followUpNudge.heldStamps(workflow.id, items);
      return held.size ? items.filter((i) => !held.has(i.stamp)) : items;
    } catch (err) {
      logger.warn(`Held-stamp check skipped for workflow ${workflow.id}: ${err.message}`);
      return items;
    }
  }

  /** Live + the team owes it: the nudge first, then the facts ride on the event (fail open). */
  async _beforeNextStepEmit(workflow, ticketId, guard, stamp) {
    try {
      const { default: followUpNudge } = await import('./followUpNudgeService.js');
      return await followUpNudge.beforeReminderEmit({ workflow, ticketId, guard, stamp });
    } catch (err) {
      logger.warn(`Reminder guard skipped for ticket ${ticketId} (the reminder goes out): ${err.message}`);
      return null;
    }
  }

  /** After the run: Shadow → the history row. Never throws. */
  async _afterNextStepGuard(workflow, ticketId, guard, result, stamp) {
    try {
      const { default: followUpNudge } = await import('./followUpNudgeService.js');
      await followUpNudge.afterReminderRun({ workflow, ticketId, guard, result, stamp });
    } catch (err) {
      logger.warn(`Reminder guard follow-up skipped for ticket ${ticketId}: ${err.message}`);
    }
  }

  /**
   * QA 09-21 #5/#8: a trigger can count only business time. `clock` on the
   * trigger node: 'always' (default, wall clock) | 'business_hours' (only the
   * hours inside the workspace's Business Hours) | 'business_days' (24 h per
   * working day, weekends and holidays skipped). The 24/7 cutoff stays as the
   * DB pre-filter (business time never elapses faster than wall time); this
   * drops the candidates whose business deadline is still ahead. One loaded
   * calendar per workflow; no calendar rows → wall clock, like the SLA clocks.
   */
  async _dueByClock(workspaceId, clock, items, hours, sinceOf, now = new Date()) {
    const mode = clock === 'business_hours' || clock === 'business_days' ? clock : 'always';
    if (mode === 'always' || !items.length) return items;
    let calendar = null;
    try {
      const { default: businessCalendarService } = await import('./businessCalendarService.js');
      calendar = await businessCalendarService.loadCalendar(workspaceId);
      if (!calendar) return items; // no business hours configured → wall clock
      const minutes = Math.max(1, Number(hours) || 1) * 60;
      const out = [];
      for (const item of items) {
        const since = sinceOf(item);
        const deadline = mode === 'business_hours'
          ? await businessCalendarService.addBusinessMinutes(since, minutes, { workspaceId, calendar })
          : await businessCalendarService.addBusinessDayMinutes(since, minutes, { workspaceId, calendar });
        if (deadline <= now) out.push(item);
      }
      return out;
    } catch (err) {
      logger.warn(`Time trigger business clock failed, using wall clock (non-fatal): ${err.message}`);
      return items;
    }
  }

  _triggerConfig(workflow) {
    const nodes = workflow.publishedDefinition?.nodes || [];
    const trigger = nodes.find((n) => n.type === 'trigger');
    return trigger?.data || {};
  }

  async _processWorkflow(workflow, stats = {}) {
    const config = this._triggerConfig(workflow);
    const now = new Date();

    let where;
    let stampFor;
    let extraFor;
    let unassignedCutoff = null;
    if (workflow.triggerType === 'ticket.aging') {
      const agingHours = Math.max(1, Number(config.agingHours) || 24);
      const cutoff = new Date(now.getTime() - agingHours * 3600 * 1000);
      where = { createdAt: { lte: cutoff } };
      stampFor = (t) => `aging:${agingHours}h:${t.id}`;
      extraFor = (t) => ({ thresholdHours: agingHours, ticketAgeMs: now.getTime() - new Date(t.createdAt).getTime() });
    } else if (workflow.triggerType === 'ticket.unassigned_for') {
      // FR 09-17 #2 — "nobody picked this up". The clock starts when the
      // ticket was last LEFT unassigned, which is the newest 'assigned'
      // activity (ticketService._audit writes one with toTechId null when a
      // ticket is released) and otherwise the creation time. Releasing a
      // ticket therefore re-arms the trigger instead of replaying the
      // original stamp.
      const unassignedHours = Math.max(1, Number(config.unassignedHours) || 4);
      const cutoff = new Date(now.getTime() - unassignedHours * 3600 * 1000);
      where = { assignedTechId: null, createdAt: { lte: cutoff } };
      unassignedCutoff = cutoff;
      stampFor = (t) => `unassigned:${unassignedHours}h:${new Date(t.unassignedSince).toISOString()}`;
      extraFor = (t) => ({
        thresholdHours: unassignedHours,
        unassignedSince: new Date(t.unassignedSince).toISOString(),
        unassignedForMs: now.getTime() - new Date(t.unassignedSince).getTime(),
      });
    } else if (workflow.triggerType === 'ticket.sla_pre_breach') {
      const preBreachMinutes = Math.max(5, Number(config.preBreachMinutes) || 60);
      const horizon = new Date(now.getTime() + preBreachMinutes * 60 * 1000);
      where = { dueBy: { gt: now, lte: horizon } };
      stampFor = (t) => `sla_pre:${preBreachMinutes}m:${new Date(t.dueBy).toISOString()}`;
      extraFor = (t) => ({ preBreachMinutes, dueBy: new Date(t.dueBy).toISOString() });
    } else if (workflow.triggerType === 'ticket.sla_breach') {
      where = { dueBy: { lt: now } };
      stampFor = (t) => `sla_breach:${new Date(t.dueBy).toISOString()}`;
      extraFor = (t) => ({ dueBy: new Date(t.dueBy).toISOString() });
    } else if (workflow.triggerType === 'ticket.requester_silent_for') {
      return this._processRequesterSilent(workflow, config, now, stats);
    } else {
      return 0;
    }

    // SLA triggers fire for Open-BASE tickets only — Pending-base statuses
    // pause the clock, so pre-breach/breach nags must not chase tickets
    // waiting on the requester. The generic aging trigger keeps Open+Pending
    // bases (workflows legitimately target "pending too long" with it).
    // Unassigned scans Open-base only for the same reason: a ticket parked on
    // the requester is not waiting for someone to pick it up.
    const slaTrigger = workflow.triggerType !== 'ticket.aging';
    const scanStatuses = await statusService.statusNamesForBase(
      workflow.workspaceId,
      slaTrigger ? 'Open' : ['Open', 'Pending'],
    );
    let tickets = await prisma.ticket.findMany({
      where: {
        workspaceId: workflow.workspaceId,
        status: { in: scanStatuses },
        isNoise: false,
        // Parked tickets wait on purpose: no aging / unassigned / SLA nags.
        parkedUntil: null,
        // QA 11-30 #2: no hand-over filter here on purpose. These scans only
        // read Open/Pending-base statuses, and a handed-over ticket is held
        // only while it is closed (the engine's handedOverHoldSkip): one whose
        // close failed is still open and keeps its automation.
        ...where,
      },
      select: { id: true, createdAt: true, dueBy: true },
      orderBy: { id: 'asc' },
      take: MAX_TICKETS_PER_WORKFLOW_TICK,
    });

    if (unassignedCutoff) {
      tickets = await this._withUnassignedSince(tickets, unassignedCutoff);
    }
    if (workflow.triggerType === 'ticket.aging') {
      tickets = await this._dueByClock(workflow.workspaceId, config.clock, tickets, Number(config.agingHours) || 24, (t) => new Date(t.createdAt), now);
    } else if (workflow.triggerType === 'ticket.unassigned_for') {
      tickets = await this._dueByClock(workflow.workspaceId, config.clock, tickets, Number(config.unassignedHours) || 4, (t) => new Date(t.unassignedSince), now);
    }
    // No stats.due here: these scans still return tickets the engine already
    // fired for (its run-level dedupe skips them), so "due" would never drop
    // to zero. Only the requester-silent scan leaves fired tickets out.

    let dispatched = 0;
    for (const ticket of tickets) {
      // The engine's run-level dedupe (workflow+version+event+ticket+stamp)
      // makes repeated ticks cheap no-ops for already-fired tickets.
      const result = await emitTicketEvent(workflow.triggerType, ticket.id, {
        source: 'time_trigger',
        dedupeStamp: stampFor(ticket),
        extra: extraFor(ticket),
        onlyWorkflowId: workflow.id,
      });
      if (result?.status === 'completed' && (result.workflowCount || 0) > 0) dispatched += 1;
    }
    return dispatched;
  }
}

/**
 * The status-entry clock's floor for one workflow: the later of the global
 * backlog-guard moment and the workflow's enabledAt. An unusable global
 * floor means now (nothing back-dated). Exported for tests.
 */
export function statusClockFloor(globalFloor, enabledAt, now = new Date()) {
  const valid = (v) => {
    const d = v ? new Date(v) : null;
    return d && !Number.isNaN(d.getTime()) ? d : null;
  };
  const global = valid(globalFloor) || new Date(now);
  const enabled = valid(enabledAt);
  return enabled && enabled > global ? enabled : global;
}

/** Current wall-clock parts in an IANA timezone (no date libraries needed). */
function zonedNowParts(timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type)?.value;
  const weekdayIndex = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  // Intl can render midnight as "24" in some environments — normalize.
  const hour = Number(get('hour')) % 24;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutesOfDay: hour * 60 + Number(get('minute')),
    weekday: weekdayIndex,
  };
}

const notificationTimeTriggerService = new NotificationTimeTriggerService();
export default notificationTimeTriggerService;
