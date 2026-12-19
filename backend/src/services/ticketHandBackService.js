import { fromZonedTime } from 'date-fns-tz';
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { ValidationError } from '../utils/errors.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';

/**
 * Hand-backs (QA 09-25 item 3): why an agent gave a ticket back to the queue.
 *
 * One row per unassign done in Ticket Pulse, for both origins:
 *  - TP-born: recorded at unassign time with the rejected episode and the
 *    rebound run attached straight away.
 *  - FS-born: recorded at unassign time (origin 'freshservice'); the sync pass
 *    that later sees FreshService's "set Agent as none" activity attaches the
 *    rejected episode + rebound run (syncService._handleTicketRebound).
 *
 * The reason reaches the assignment AI through `reboundFrom.reason` on the
 * rebound run, and the review surface (Assignment Review → Hand-backs) reads
 * it back as a process signal — never a per-person ranking.
 *
 * Every read here degrades to empty on a missing table/column, so a partial
 * deploy (migration not applied yet) never breaks an unassign.
 */

export const HAND_BACK_REASONS = Object.freeze({
  location: 'Location issue',
  capacity: 'Capacity full',
  competency: 'Competency mismatch',
  // QA 10-16 item 1: two more reasons, and the same dialog for a reassignment.
  access: 'Access / permission limited',
  escalate: 'Escalate to Advanced Troubleshooting Team',
  other: 'Other',
  skipped: 'No reason given',
  // QA 12-18 #5: the workspace does not ask (handback_reason_ws<N> mode 'off').
  not_asked: 'Not asked',
});

const REAL_REASON_CODES = new Set(['location', 'capacity', 'competency', 'access', 'escalate', 'other']);
/** Codes that record a change with no reason given (Skip, or the workspace does not ask). */
export const NO_REASON_CODES = Object.freeze(['skipped', 'not_asked']);
export function isNoReasonCode(code) {
  return NO_REASON_CODES.includes(code);
}

/**
 * QA 10-16 item 1: the same reason is now asked when the assignee changes to
 * another person, not only when it is cleared. Both land in ticket_hand_backs
 * (one list for the reports). A reassignment row is told apart by the audit row
 * written with it (ticket_activities.details.handBack.kind = 'reassign', with
 * the new person) - the table has no column for it and gets no migration.
 * Escalate only makes sense when the ticket goes back to the queue.
 */
export const HAND_BACK_KINDS = Object.freeze({ UNASSIGN: 'unassign', REASSIGN: 'reassign' });
const UNASSIGN_ONLY_CODES = new Set(['escalate']);
// The AI correction loop keeps its own four codes; a reason given in the
// dialog on a reassignment over an AI pick is recorded there too.
const OVERRIDE_CODE_FOR = Object.freeze({ competency: 'wrong_skill', capacity: 'load_balancing' });
export function overrideCodeFor(code) {
  if (!REAL_REASON_CODES.has(code)) return null;
  return OVERRIDE_CODE_FOR[code] || 'other';
}
// How far apart a hand-back row and its audit row may be.
const EVENT_MATCH_MS = 2 * 60 * 1000;
const NOTE_MAX = 500;
// FS-born: how far apart our unassign and FreshService's activity timestamp may
// be and still be the same event.
export const FS_ATTACH_WINDOW_MS = 15 * 60 * 1000;
// QA 10-07 #2: how long the sync gets to report an unassign done in Ticket
// Pulse before the sweep routes it from our own record, and how far back the
// sweep looks.
export const FS_REBOUND_GRACE_MS = 10 * 60 * 1000;
export const FS_REBOUND_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SWEEP_MAX_TRIES = 3;
const sweepTries = new Map();

export function handBackLabel(code) {
  return HAND_BACK_REASONS[code] || null;
}

export function isRealReason(code) {
  return REAL_REASON_CODES.has(code);
}

/**
 * Validate a `handBack: { code, note }` payload. Returns null when absent,
 * otherwise `{ code, note }`. 'other' needs a note; 'skipped' carries none.
 */
export function normalizeHandBack(input, { kind = HAND_BACK_KINDS.UNASSIGN } = {}) {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new ValidationError('handBack must be an object like { code, note }');
  }
  const code = String(input.code || '').trim().toLowerCase();
  if (!HAND_BACK_REASONS[code]) {
    throw new ValidationError(`handBack.code must be one of ${Object.keys(HAND_BACK_REASONS).join(', ')}`);
  }
  if (kind === HAND_BACK_KINDS.REASSIGN && UNASSIGN_ONLY_CODES.has(code)) {
    throw new ValidationError('Escalate sends the ticket back to the queue for someone more advanced - choose Unassigned to escalate');
  }
  let note = input.note === undefined || input.note === null ? '' : String(input.note).trim();
  if (note.length > NOTE_MAX) note = note.slice(0, NOTE_MAX);
  if (code === 'other' && !note) {
    throw new ValidationError('Add a short note when the reason is Other');
  }
  if (isNoReasonCode(code)) note = '';
  return { code, note: note || null };
}

/** The `reboundFrom.reason` block the AI prompt and review surfaces read. */
export function reasonForRebound(row, { escalation = null } = {}) {
  if (!row || !isRealReason(row.reasonCode || row.code)) return null;
  const code = row.reasonCode || row.code;
  return {
    code,
    label: handBackLabel(code),
    note: (row.reasonNote ?? row.note) || null,
    ...(code === 'escalate' && escalation ? { escalation } : {}),
  };
}

/**
 * The audit-row half of a hand-back (`details.handBack`): kind, the new person
 * on a reassignment, the escalation snapshot. Matched by ticket + time.
 * @returns {Promise<Map<number, object>>} hand-back row id → details.handBack
 */
export async function handBackEventDetails(rows) {
  const list = (rows || []).filter((r) => r?.id && r.ticketId && r.createdAt);
  const out = new Map();
  if (!list.length) return out;
  const times = list.map((r) => new Date(r.createdAt).getTime());
  const activities = await Promise.resolve()
    .then(() => prisma.ticketActivity.findMany({
      where: {
        ticketId: { in: [...new Set(list.map((r) => r.ticketId))] },
        activityType: { in: ['assigned', 'fs_write_back'] },
        performedAt: { gte: new Date(Math.min(...times) - EVENT_MATCH_MS), lte: new Date(Math.max(...times) + EVENT_MATCH_MS) },
      },
      select: { ticketId: true, performedAt: true, details: true },
      orderBy: { performedAt: 'desc' },
      take: 2000,
    }))
    .catch(() => []);
  for (const r of list) {
    const at = new Date(r.createdAt).getTime();
    const hit = (activities || []).find((a) => a.ticketId === r.ticketId
      && a.details?.handBack
      && Math.abs(new Date(a.performedAt).getTime() - at) <= EVENT_MATCH_MS
      && (!a.details.handBack.fromTechId || !r.technicianId || Number(a.details.handBack.fromTechId) === Number(r.technicianId)));
    if (hit) out.set(r.id, hit.details.handBack);
  }
  return out;
}

const isReassignEvent = (details) => details?.kind === HAND_BACK_KINDS.REASSIGN;

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const FALLBACK_TIMEZONE = 'America/Vancouver';

async function workspaceTimezone(workspaceId) {
  const ws = await Promise.resolve()
    .then(() => prisma.workspace.findUnique({ where: { id: Number(workspaceId) }, select: { defaultTimezone: true } }))
    .catch(() => null);
  return ws?.defaultTimezone || FALLBACK_TIMEZONE;
}

export function parseRangeBound(value, timezone, edge = 'start') {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim();
  if (DATE_ONLY_RE.test(text)) {
    const local = edge === 'end' ? `${text}T23:59:59.999` : `${text}T00:00:00.000`;
    const d = fromZonedTime(local, timezone || FALLBACK_TIMEZONE);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d;
}

const ticketHandBackService = {
  async record({
    workspaceId, ticketId, technicianId = null, actor = null, handBack,
    selfHandBack = true, origin, episodeId = null, pipelineRunId = null,
  }) {
    if (!handBack) return null;
    return Promise.resolve()
      .then(() => prisma.ticketHandBack.create({
        data: {
          workspaceId,
          ticketId,
          technicianId: technicianId || null,
          actorTechId: actor?.technicianId || null,
          actorName: actor?.name || actor?.email || null,
          selfHandBack: Boolean(selfHandBack),
          reasonCode: handBack.code,
          reasonNote: handBack.note || null,
          origin,
          episodeId,
          pipelineRunId,
        },
      }))
      .catch((err) => {
        logger.warn(`Hand-back record skipped for ticket ${ticketId}: ${err.message}`);
        return null;
      });
  },

  async attach(id, { episodeId, pipelineRunId } = {}) {
    if (!id) return null;
    const data = {};
    if (episodeId) data.episodeId = episodeId;
    if (pipelineRunId) data.pipelineRunId = pipelineRunId;
    if (!Object.keys(data).length) return null;
    return Promise.resolve()
      .then(() => prisma.ticketHandBack.update({ where: { id }, data }))
      .catch((err) => {
        logger.debug?.(`Hand-back attach skipped (${id}): ${err.message}`);
        return null;
      });
  },

  /**
   * FS-born: the TP-side row waiting for sync to see the rejection. Matches the
   * same ticket (and previous tech when known) within FS_ATTACH_WINDOW_MS of
   * FreshService's unassign timestamp, not yet tied to an episode.
   */
  async findPendingForRebound({ ticketId, technicianId = null, unassignedAt }) {
    const at = unassignedAt ? new Date(unassignedAt) : new Date();
    if (Number.isNaN(at.getTime())) return null;
    const row = await Promise.resolve()
      .then(() => prisma.ticketHandBack.findFirst({
        where: {
          ticketId,
          origin: 'freshservice',
          episodeId: null,
          ...(technicianId ? { technicianId } : {}),
          createdAt: {
            gte: new Date(at.getTime() - FS_ATTACH_WINDOW_MS),
            lte: new Date(at.getTime() + FS_ATTACH_WINDOW_MS),
          },
        },
        orderBy: { createdAt: 'desc' },
      }))
      .catch(() => null);
    if (!row) return null;
    // QA 10-16: a reason given for a reassignment to a named person is not
    // the unassign FreshService is reporting.
    const details = await handBackEventDetails([row]).catch(() => new Map());
    return isReassignEvent(details.get(row.id)) ? null : row;
  },

  /**
   * QA 10-07 #2 (#245867, #245870 on 6 Oct 2026): an agent unassigned a
   * FreshService ticket inside Ticket Pulse, and the ticket then waited 22
   * and 17 hours with nobody on it. Re-routing was left to the next sync
   * pass noticing FreshService's "agent set to none" activity; when that
   * pass misses it there is no second look, because the ticket does not
   * change again. We wrote the hand-back row ourselves, so we do not need
   * FreshService to tell us: a row older than the grace period with no
   * routing run, on a ticket that is still open and unassigned, gets its
   * rebound run from here. Runs from the per-workspace fast-sync tick.
   */
  async sweepUnroutedFsHandBacks(workspaceId, { now = new Date() } = {}) {
    const at = now.getTime();
    const rows = await Promise.resolve()
      .then(() => prisma.ticketHandBack.findMany({
        where: {
          workspaceId: Number(workspaceId),
          origin: 'freshservice',
          pipelineRunId: null,
          createdAt: { gte: new Date(at - FS_REBOUND_MAX_AGE_MS), lte: new Date(at - FS_REBOUND_GRACE_MS) },
        },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }))
      .catch(() => []);
    const out = { checked: rows.length, queued: 0 };
    if (!rows.length) return out;
    const events = await handBackEventDetails(rows).catch(() => new Map());

    let liveNames = ['Open', 'Pending'];
    try {
      const { default: statusService } = await import('./statusService.js');
      const found = await statusService.statusNamesForBase(Number(workspaceId), ['Open', 'Pending']);
      if (Array.isArray(found) && found.length) liveNames = found;
    } catch { /* keep the fallback */ }

    const seenTickets = new Set();
    for (const row of rows) {
      // Newest first: only a ticket's latest hand-back can still be waiting.
      if (seenTickets.has(row.ticketId)) continue;
      seenTickets.add(row.ticketId);
      // A reassignment to a named person never needs routing from here.
      if (isReassignEvent(events.get(row.id))) continue;
      if ((sweepTries.get(row.id) || 0) >= SWEEP_MAX_TRIES) continue;
      try {
        const ticket = await prisma.ticket.findUnique({
          where: { id: row.ticketId },
          select: { id: true, workspaceId: true, status: true, isNoise: true, assignedTechId: true, freshserviceTicketId: true },
        });
        if (!ticket || ticket.assignedTechId || ticket.isNoise === true || !liveNames.includes(ticket.status)) continue;
        // Any routing run since the hand-back means it was looked at again.
        const laterRun = await prisma.assignmentPipelineRun.findFirst({
          where: { ticketId: ticket.id, createdAt: { gte: row.createdAt } },
          select: { id: true },
        });
        if (laterRun) continue;

        sweepTries.set(row.id, (sweepTries.get(row.id) || 0) + 1);
        const prevTech = row.technicianId
          ? await prisma.technician.findUnique({ where: { id: row.technicianId }, select: { name: true } }).catch(() => null)
          : null;
        const prevTechName = prevTech?.name || 'The previous assignee';
        const rejectionCount = Math.max(1, await Promise.resolve()
          .then(() => prisma.ticketAssignmentEpisode.count({ where: { ticketId: ticket.id, endMethod: 'rejected' } }))
          .catch(() => 1));
        const reason = reasonForRebound(row, { escalation: events.get(row.id)?.escalation || null });
        const unassignedAt = new Date(row.createdAt).toISOString();
        const reboundFrom = {
          previousTechId: row.technicianId || null,
          previousTechName: prevTechName,
          unassignedAt,
          unassignedByName: row.actorName || null,
          reboundCount: rejectionCount,
          source: 'ticketpulse',
          ...(reason ? { reason } : {}),
        };
        const { queueReboundRun } = await import('./reboundRunService.js');
        const result = await queueReboundRun({
          ticketId: ticket.id,
          workspaceId: ticket.workspaceId,
          reboundFrom,
          returnedPhrase: `${prevTechName} was assigned this ticket and handed it back in Ticket Pulse on ${unassignedAt.slice(0, 10)}`,
          freshserviceTicketId: ticket.freshserviceTicketId,
          onRun: (run) => this.attach(row.id, { pipelineRunId: run.id }),
        });
        if (result?.runId) await this.attach(row.id, { pipelineRunId: result.runId });
        if (['queued', 'exhausted'].includes(result?.outcome)) {
          out.queued += 1;
          logger.warn('Hand-back sweep: the sync never reported this unassign - routing it from our own record', {
            ticketId: ticket.id,
            freshserviceTicketId: ticket.freshserviceTicketId?.toString?.() || null,
            handBackId: row.id,
            waitedMinutes: Math.round((at - new Date(row.createdAt).getTime()) / 60000),
            outcome: result.outcome,
          });
        }
      } catch (err) {
        logger.warn(`Hand-back sweep skipped row ${row.id}: ${err.message}`);
      }
    }
    return out;
  },

  async forTicket(ticketId, workspaceId) {
    const rows = await Promise.resolve()
      .then(() => prisma.ticketHandBack.findMany({
        where: { ticketId, workspaceId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }))
      .catch(() => []);
    if (!rows?.length) return [];
    const events = await handBackEventDetails(rows).catch(() => new Map());
    return rows.map((r) => {
      const ev = events.get(r.id) || null;
      return {
        ...r,
        reasonLabel: handBackLabel(r.reasonCode),
        kind: isReassignEvent(ev) ? 'reassigned' : 'handed_back',
        toTechId: isReassignEvent(ev) ? (ev.toTechId ?? null) : null,
        toTechName: isReassignEvent(ev) ? (ev.toTechName || null) : null,
        escalation: r.reasonCode === 'escalate' ? (ev?.escalation || null) : null,
      };
    });
  },

  /**
   * Latest stored reason per (ticketId, technicianId) — for the AI risk
   * signals and the Bounced tab. Map key: `${ticketId}:${technicianId}`.
   */
  async latestByTicketTech(workspaceId, { ticketIds = [], technicianIds = null, since = null } = {}) {
    const ids = [...new Set(ticketIds.filter(Boolean))];
    if (!ids.length) return new Map();
    const rows = await Promise.resolve()
      .then(() => prisma.ticketHandBack.findMany({
        where: {
          workspaceId,
          ticketId: { in: ids },
          ...(technicianIds ? { technicianId: { in: technicianIds } } : {}),
          ...(since ? { createdAt: { gte: since } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        select: { ticketId: true, technicianId: true, reasonCode: true, reasonNote: true, createdAt: true },
      }))
      .catch(() => []);
    const map = new Map();
    for (const r of rows || []) {
      const key = `${r.ticketId}:${r.technicianId}`;
      if (!map.has(key)) map.set(key, { ...r, reasonLabel: handBackLabel(r.reasonCode) });
    }
    return map;
  },

  /**
   * Review list: hand-backs for a workspace, newest first, with the ticket,
   * category, who handed it back, and where the AI sent it next. Summary is
   * by reason and by category only — process framing, no per-person tally.
   */
  async listForWorkspace(workspaceId, { reason = null, from = null, to = null, technicianId = null, limit = 200 } = {}) {
    const take = Math.min(Math.max(Number(limit) || 200, 1), 500);
    const createdAt = {};
    // Review S2: a date-only bound is a whole day in the workspace timezone
    // (from = start of that day, to = end of it), never midnight UTC.
    const dateOnly = (v) => typeof v === 'string' && DATE_ONLY_RE.test(v.trim());
    const tz = (dateOnly(from) || dateOnly(to)) ? await workspaceTimezone(workspaceId) : null;
    const fromDate = parseRangeBound(from, tz, 'start');
    const toDate = parseRangeBound(to, tz, 'end');
    if (fromDate) createdAt.gte = fromDate;
    if (toDate) createdAt.lte = toDate;
    const where = {
      workspaceId,
      ...(reason ? { reasonCode: String(reason) } : {}),
      ...(technicianId ? { technicianId: Number(technicianId) } : {}),
      ...(Object.keys(createdAt).length ? { createdAt } : {}),
    };
    const rows = await Promise.resolve()
      .then(() => prisma.ticketHandBack.findMany({ where, orderBy: { createdAt: 'desc' }, take }))
      .catch((err) => {
        logger.debug?.(`Hand-back list unavailable: ${err.message}`);
        return [];
      });
    if (!rows.length) return { items: [], summary: { total: 0, byReason: [], byCategory: [] } };

    const ticketIds = [...new Set(rows.map((r) => r.ticketId))];
    const techIds = [...new Set(rows.flatMap((r) => [r.technicianId, r.actorTechId]).filter(Boolean))];
    const runIds = [...new Set(rows.map((r) => r.pipelineRunId).filter(Boolean))];

    const [tickets, techs, linkedRuns, reboundRuns] = await Promise.all([
      Promise.resolve().then(() => prisma.ticket.findMany({
        where: { id: { in: ticketIds } },
        select: {
          id: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true,
          internalCategoryId: true, internalCategory: { select: { id: true, name: true } },
          tpSkill: true, ticketCategory: true, assignedTechId: true,
        },
      })).catch(() => []),
      Promise.resolve().then(() => prisma.technician.findMany({
        where: { id: { in: techIds } },
        select: { id: true, name: true, photoUrl: true },
      })).catch(() => []),
      runIds.length
        ? Promise.resolve().then(() => prisma.assignmentPipelineRun.findMany({
          where: { id: { in: runIds } },
          select: RUN_SELECT,
        })).catch(() => [])
        : [],
      // Rows not linked to a run yet (FS-born awaiting sync, or a run created
      // after the row): the first rebound run for the ticket after the row.
      Promise.resolve().then(() => prisma.assignmentPipelineRun.findMany({
        where: {
          ticketId: { in: [...new Set(rows.filter((r) => !r.pipelineRunId).map((r) => r.ticketId))] },
          triggerSource: { in: ['rebound', 'rebound_exhausted'] },
          createdAt: { gte: rows[rows.length - 1].createdAt },
        },
        orderBy: { createdAt: 'asc' },
        select: RUN_SELECT,
      })).catch(() => []),
    ]);

    const events = await handBackEventDetails(rows).catch(() => new Map());
    const ticketById = new Map(tickets.map((t) => [t.id, t]));
    const techById = new Map(techs.map((t) => [t.id, t]));
    const runById = new Map(linkedRuns.map((r) => [r.id, r]));
    const assignedIds = [...new Set([...linkedRuns, ...reboundRuns].map((r) => r.assignedTechId).filter(Boolean))]
      .filter((id) => !techById.has(id));
    if (assignedIds.length) {
      const more = await Promise.resolve().then(() => prisma.technician.findMany({
        where: { id: { in: assignedIds } }, select: { id: true, name: true, photoUrl: true },
      })).catch(() => []);
      for (const t of more) techById.set(t.id, t);
    }

    const items = rows.map((r) => {
      const t = ticketById.get(r.ticketId) || null;
      const ev = events.get(r.id) || null;
      const reassigned = isReassignEvent(ev);
      // A reassignment went straight to a named person: no rebound run to read.
      const run = reassigned
        ? null
        : r.pipelineRunId
          ? runById.get(r.pipelineRunId)
          : reboundRuns.find((x) => x.ticketId === r.ticketId && new Date(x.createdAt) >= new Date(r.createdAt));
      const categoryName = t?.internalCategory?.name || t?.tpSkill || t?.ticketCategory || null;
      return {
        id: r.id,
        createdAt: r.createdAt,
        origin: r.origin,
        kind: reassigned ? 'reassigned' : 'handed_back',
        reasonCode: r.reasonCode,
        reasonLabel: handBackLabel(r.reasonCode),
        reasonNote: r.reasonNote || null,
        escalation: r.reasonCode === 'escalate' ? (ev?.escalation || null) : null,
        selfHandBack: r.selfHandBack !== false,
        episodeId: r.episodeId || null,
        ticket: t ? {
          id: t.id,
          displayRef: ticketDisplayRef(t),
          subject: t.subject,
          categoryId: t.internalCategoryId || null,
          categoryName,
        } : { id: r.ticketId, displayRef: `TP-ID-${r.ticketId}`, subject: null, categoryId: null, categoryName: null },
        technician: r.technicianId ? { id: r.technicianId, name: techById.get(r.technicianId)?.name || null } : null,
        actor: { id: r.actorTechId || null, name: r.actorName || techById.get(r.actorTechId)?.name || null },
        next: reassigned
          ? { runId: null, text: `Moved to ${ev.toTechName || techById.get(ev.toTechId)?.name || 'another person'}`, decision: null, status: null }
          : describeNext(run, techById),
      };
    });

    const byReason = new Map();
    const byCategory = new Map();
    for (const it of items) {
      byReason.set(it.reasonCode, (byReason.get(it.reasonCode) || 0) + 1);
      const cat = it.ticket.categoryName || 'Uncategorized';
      byCategory.set(cat, (byCategory.get(cat) || 0) + 1);
    }
    return {
      items,
      summary: {
        total: items.length,
        byReason: [...byReason.entries()]
          .map(([code, count]) => ({ code, label: handBackLabel(code), count }))
          .sort((a, b) => b.count - a.count),
        byCategory: [...byCategory.entries()]
          .map(([name, count]) => ({ name, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 12),
      },
    };
  },
};

const RUN_SELECT = {
  id: true, ticketId: true, status: true, decision: true, triggerSource: true,
  assignedTechId: true, recommendation: true, createdAt: true,
};

/** Where the AI sent it next, from the rebound run (plain words). */
export function describeNext(run, techById = new Map()) {
  if (!run) return null;
  const top = Array.isArray(run.recommendation?.recommendations) ? run.recommendation.recommendations[0] : null;
  const assigned = run.assignedTechId ? techById.get(run.assignedTechId)?.name || null : null;
  let text;
  if (run.triggerSource === 'rebound_exhausted') text = 'Stopped re-routing — needs a manual pick';
  else if (assigned && ['approved', 'modified', 'auto_assigned'].includes(run.decision)) text = `Assigned to ${assigned}`;
  else if (run.decision === 'pending_review' && (top?.techName || top?.name)) text = `Suggested ${top.techName || top.name} (awaiting review)`;
  else if (run.decision === 'rejected') text = 'Suggestion dismissed';
  else if (run.status === 'queued') text = 'Queued for business hours';
  else if (run.status === 'running') text = 'AI is choosing';
  else if (top?.techName || top?.name) text = `Suggested ${top.techName || top.name}`;
  else text = run.status ? `Run ${run.status}` : null;
  return { runId: run.id, text, decision: run.decision || null, status: run.status || null };
}

export default ticketHandBackService;
