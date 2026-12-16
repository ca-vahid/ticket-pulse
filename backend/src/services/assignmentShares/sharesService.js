import { Prisma } from '@prisma/client';
import prisma from '../prisma.js';
import settingsRepository from '../settingsRepository.js';
import logger from '../../utils/logger.js';
import { ticketDisplayRef } from '../../utils/ticketOrigin.js';
import assigneeAway from '../assigneeAwayService.js';
import {
  applyPatch, buildLedger, decide, expandRule, hasShares, normalizeRule, normalizeSettings, periodOf, previewSequence,
  promoteSuggestion, recordFor, ruleFor, ruleReady, sectionsFor, summarizeReport, toStored, validateRule, onLeaveAt, workingAt,
  AWAY_AHEAD_DAYS, LEGACY_RULE_ID, awayWindows, summarizeAway,
} from './rules.js';

/**
 * Ticket shares — the part that reads and remembers (QA 10-16 item 4, proof
 * of concept; rules per category with internal groups QA 11-26 #3–6). The
 * rules themselves are in rules.js (pure).
 *
 * - Settings live in app_settings under `assignment_shares_ws<id>` (no table):
 *   v2 `{ v: 2, seq, rules: [...], history }`. A v1 object (one set of
 *   categories and people) is read as one rule, 'r1', and decides exactly as
 *   before; it is rewritten as v2 on the next save.
 * - A ticket uses the switched-on rule whose categories cover it (categories
 *   never overlap), with that rule's mode and period.
 * - A group's share is split across its CURRENT members (re-read on every
 *   decision): active internal groups (origin 'local') of the workspace, and
 *   members who can take tickets (active or assignable-only).
 * - Counts are read live from `tickets` on every decision: created this
 *   period, in the rule's categories, held by someone on the rule, not noise,
 *   not deleted, not a duplicate or merged away. No credits table: a person's
 *   "earned" share is worked out again from those tickets and the leave rows.
 *   What that loses: shares and the list are the CURRENT ones for the whole
 *   period, so someone added (or given more) mid-period earns as if they had
 *   been there from its start and catches up a little.
 * - Live picks still waiting for a reviewer (suggest-only) count as held by
 *   the person picked for 24 hours, plus decisions made in this process a
 *   moment ago (the ledger) — so five tickets at once do not all go to one
 *   person. The check-then-remember step runs one at a time per workspace.
 * - Off everywhere by default. Shadow records "would have" on the run and
 *   changes nothing.
 *
 * Nothing here may ever fail an assignment: every public method catches and
 * answers "leave it as it was".
 */

export const settingsKey = (workspaceId) => `assignment_shares_ws${Number(workspaceId)}`;
export const SAVE_CONFLICT = 'Someone else changed the shares a moment ago. Reload to see their change';

/** Integration sandboxes: never. */
const SANDBOX_WORKSPACES = [6, 7, 8, 9];
const SETTINGS_CACHE_MS = 15 * 1000;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const LEDGER_KEEP_MS = 30 * MINUTE_MS;
const RESERVE_MS = DAY_MS;
const LOCK_TIMEOUT_MS = 15 * 1000;
const COUNT_ROWS = 5000;
const REPORT_ROWS = 4000;
const EVENT_ROWS = 25;

const soft = (fn, fallback = null) => Promise.resolve().then(fn).catch((err) => {
  logger.debug?.(`Ticket shares read degraded: ${err.message}`);
  return fallback;
});
const positive = (n) => Number.isInteger(n) && n > 0;

class AssignmentSharesService {
  constructor() {
    this._settingsCache = new Map();
    this._ledger = new Map();
    this._locks = new Map();
  }

  /** For tests. */
  _reset() {
    this._settingsCache.clear();
    this._ledger.clear();
    this._locks.clear();
  }

  // ---- settings ------------------------------------------------------------

  async getSettings(workspaceId, { fresh = false } = {}) {
    const ws = Number(workspaceId);
    const cached = this._settingsCache.get(ws);
    if (!fresh && cached && Date.now() - cached.at < SETTINGS_CACHE_MS) return cached.value;
    let failed = false;
    const raw = await Promise.resolve().then(() => settingsRepository.get(settingsKey(ws))).catch((err) => {
      failed = true;
      logger.debug?.(`Ticket shares settings unreadable: ${err.message}`);
      return null;
    });
    // A read that FAILS is "off for this decision": never act on settings we could not read.
    if (failed) return { ...normalizeSettings(null), unreadable: true };
    const value = normalizeSettings(raw);
    this._settingsCache.set(ws, { at: Date.now(), value });
    return value;
  }

  /**
   * The workspace's people (active or assignable), categories (active) and
   * internal groups (active, origin 'local', with members who are among those
   * people), for the editor and the checks.
   */
  async options(workspaceId) {
    const ws = Number(workspaceId);
    const people = await soft(() => prisma.technician.findMany({
      where: { workspaceId: ws, OR: [{ isActive: true }, { assignableOnly: true }] },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 300,
    }), []);
    const cats = await soft(() => prisma.competencyCategory.findMany({
      where: { workspaceId: ws, isActive: true },
      select: { id: true, name: true, parentId: true },
      orderBy: { name: 'asc' },
      take: 500,
    }), []);
    const tops = (cats || []).filter((c) => !c.parentId);
    const categories = tops.map((t) => ({
      id: t.id,
      name: t.name,
      subcategories: (cats || []).filter((c) => c.parentId === t.id).map((c) => ({ id: c.id, name: c.name })),
    }));
    const personIds = new Set((people || []).map((p) => p.id));
    const groupRows = await soft(() => prisma.group.findMany({
      where: { workspaceId: ws, origin: 'local', isActive: true },
      select: { id: true, name: true, members: { select: { technicianId: true }, take: 300 } },
      orderBy: { name: 'asc' },
      take: 200,
    }), []);
    const groups = (groupRows || []).map((g) => ({
      id: g.id,
      name: g.name,
      memberIds: [...new Set((g.members || []).map((m) => m.technicianId))].filter((id) => personIds.has(id)),
    }));
    return { people: (people || []).map((p) => ({ id: p.id, name: p.name })), categories, groups };
  }

  /**
   * A save: `{ rule }` adds or changes one rule (no id = new), `{ removeRuleId }`
   * removes one, and the v1 body `{ mode, period, categoryIds, members }`
   * changes the first rule.
   *
   * Saves run one at a time per workspace (the same lock as decisions), and
   * `expectedUpdatedAt` (the settings' updatedAt the editor loaded; null =
   * never saved) must still be the stored one: otherwise another admin saved
   * in between and nothing is written (`conflict: true`). Omitted (an older
   * page) = not checked, as before.
   * @returns {{ settings, changes, errors, ruleId, conflict? }} — errors non-empty = nothing was saved.
   */
  async saveSettings(workspaceId, patch = {}, { by = null, now = new Date(), expectedUpdatedAt } = {}) {
    const ws = Number(workspaceId);
    if (SANDBOX_WORKSPACES.includes(ws)) return { settings: await this.getSettings(ws, { fresh: true }), changes: [], errors: ['Ticket shares are not available in an integration sandbox'], ruleId: null };
    return this._withLock(ws, () => this._save(ws, patch, { by, now, expectedUpdatedAt }));
  }

  async _save(ws, patch, { by, now, expectedUpdatedAt }) {
    const current = await this.getSettings(ws, { fresh: true });
    if (current.unreadable) return { settings: current, changes: [], errors: ['The current settings could not be read; nothing was saved'], ruleId: null };
    if (expectedUpdatedAt !== undefined && (expectedUpdatedAt || null) !== (current.updatedAt || null)) {
      return { settings: current, changes: [], errors: [SAVE_CONFLICT], ruleId: null, conflict: true };
    }
    const { people, categories, groups } = await this.options(ws);
    const validTechIds = new Set(people.map((p) => p.id));
    const validCategoryIds = new Set(categories.flatMap((c) => [c.id, ...c.subcategories.map((s) => s.id)]));
    const parentOf = new Map(categories.flatMap((c) => c.subcategories.map((s) => [s.id, c.id])));
    const categoryNames = new Map(categories.flatMap((c) => [[c.id, c.name], ...c.subcategories.map((s) => [s.id, s.name])]));
    const groupInfo = new Map(groups.map((g) => [g.id, { name: g.name, techIds: g.memberIds }]));
    const names = new Map(people.map((p) => [p.id, p.name]));
    const { next, changes, errors, ruleId } = applyPatch(current, patch, {
      by, now, validTechIds, validCategoryIds, groups: groupInfo, names, parentOf, categoryNames,
    });
    if (errors.length) return { settings: current, changes: [], errors, ruleId: null };
    await settingsRepository.set(settingsKey(ws), JSON.stringify(toStored(next)));
    this._settingsCache.delete(ws);
    logger.info('Ticket shares settings saved', {
      workspaceId: ws, by, ruleId, modes: next.rules.map((r) => `${r.id}:${r.mode}`), changes: changes.map((c) => c.field),
    });
    return { settings: await this.getSettings(ws, { fresh: true }), changes, errors: [], ruleId };
  }

  // ---- the lock and the in-process ledger -----------------------------------

  _note(workspaceId, entry) {
    const ws = Number(workspaceId);
    const cutoff = Date.now() - LEDGER_KEEP_MS;
    const list = (this._ledger.get(ws) || []).filter((e) => e.noted >= cutoff && e.ticketId !== entry.ticketId);
    list.push({ ...entry, noted: Date.now() });
    this._ledger.set(ws, list);
  }

  /**
   * Cross-training (QA 12-15 item 2) gave this ticket to a learner instead of
   * the share rule's pick: forget the pick noted a moment ago, so it is not
   * counted as held by that person. From then on the ticket counts like any
   * other: held by a learner who is not on the rule, it sits outside the split
   * and earns nobody a share; held by a learner who is on it, it is theirs.
   */
  // Called after the run is saved, inside the same lock as the decisions, so
  // a share decision in progress never reads a half-changed ledger.
  async release(workspaceId, ticketId) {
    const ws = Number(workspaceId);
    const id = Number(ticketId);
    return this._withLock(ws, async () => {
      const list = this._ledger.get(ws);
      if (!list) return false;
      const next = list.filter((e) => e.ticketId !== id);
      this._ledger.set(ws, next);
      return next.length !== list.length;
    });
  }

  async _withLock(workspaceId, fn) {
    const ws = Number(workspaceId);
    const previous = this._locks.get(ws) || Promise.resolve();
    let release;
    const mine = new Promise((resolve) => { release = resolve; });
    this._locks.set(ws, previous.then(() => mine));
    let timer = null;
    await Promise.race([previous, new Promise((resolve) => { timer = setTimeout(resolve, LOCK_TIMEOUT_MS); timer.unref?.(); })]);
    clearTimeout(timer);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  // ---- the state the rule needs ----------------------------------------------

  async _timeZone(ws) {
    const workspace = await soft(() => prisma.workspace.findUnique({ where: { id: ws }, select: { defaultTimezone: true } }), null);
    return workspace?.defaultTimezone || 'America/Vancouver';
  }

  /**
   * A rule's groups with their CURRENT members: active internal groups of the
   * workspace. `failed` = the read failed (the caller must not act on it).
   * @returns {{ map: Map<number, {name, techIds:number[]}>, failed:boolean }}
   */
  async _groupInfo(ws, groupIds = []) {
    const ids = [...new Set(groupIds.map(Number).filter(positive))];
    if (!ids.length) return { map: new Map(), failed: false };
    let failed = false;
    const rows = await Promise.resolve().then(() => prisma.group.findMany({
      where: { id: { in: ids }, workspaceId: ws, origin: 'local', isActive: true },
      select: { id: true, name: true, members: { select: { technicianId: true }, take: 300 } },
      take: 50,
    })).catch((err) => {
      failed = true;
      logger.debug?.(`Ticket shares groups unreadable: ${err.message}`);
      return [];
    });
    const map = new Map((rows || []).map((g) => [g.id, { name: g.name, techIds: (g.members || []).map((m) => m.technicianId) }]));
    return { map, failed };
  }

  /**
   * A rule → who takes its tickets now (rules.expandRule) with the people's
   * rows. Group and rest members who cannot take tickets (inactive, another
   * workspace) are left out of the split; a person named on their own stays
   * and is "not active" for the pick, as always.
   */
  async _expand(ws, rule) {
    const { map: groups, failed } = await this._groupInfo(ws, (rule.groups || []).map((g) => g.groupId));
    const ids = [...new Set([
      ...(rule.members || []).map((m) => m.techId),
      ...[...groups.values()].flatMap((g) => g.techIds),
      ...(rule.rest?.evenly ? rule.rest.techIds || [] : []),
    ].map(Number).filter(positive))];
    const techs = ids.length ? await soft(() => prisma.technician.findMany({
      where: { id: { in: ids }, workspaceId: ws },
      select: { id: true, name: true, isActive: true, assignableOnly: true, timezone: true, workStartTime: true, workEndTime: true },
      take: 300,
    }), []) : [];
    const names = new Map((techs || []).map((t) => [t.id, t.name]));
    const active = new Set((techs || []).filter((t) => t.isActive || t.assignableOnly).map((t) => t.id));
    const expanded = expandRule(rule, { groups, activeIds: active, names });
    // Group and rest members of this workspace who went inactive: out of the
    // split, but the report still shows them (their tickets in the window).
    const placed = new Set(expanded.people.map((p) => p.techId));
    const known = new Set((techs || []).map((t) => t.id));
    const dropped = [];
    const drop = (id, slotKey, group = null) => {
      if (!known.has(id) || active.has(id) || placed.has(id)) return;
      placed.add(id);
      dropped.push({ techId: id, pct: 0, slotKey, ...(group ? { group } : {}), inactive: true });
    };
    for (const g of rule.groups || []) {
      const info = groups.get(g.groupId);
      for (const id of info?.techIds || []) drop(Number(id), `g${g.groupId}`, info.name);
    }
    if (rule.rest?.evenly) for (const id of rule.rest.techIds || []) drop(Number(id), 'rest');
    return { expanded, dropped, techs: techs || [], names, active, groupsFailed: failed };
  }

  /**
   * Everything one decision (or the preview) needs, read once.
   * @param {object} p
   * @param {object} p.rule          the normalised rule (or a draft for the preview)
   * @param {boolean} p.reserve      count Live picks still waiting for a reviewer + this process's ledger
   * @param {number|null} p.excludeTicketId  the ticket being decided
   * @param {number[]} p.handedBack  people who handed this ticket back: out for it
   * @returns {null | object} null = the rule's groups could not be read: do not act.
   */
  async _state(ws, { rule, now = new Date(), reserve = false, excludeTicketId = null, handedBack = [] } = {}) {
    const timeZone = await this._timeZone(ws);
    const period = periodOf(now, rule.period, timeZone);
    const { expanded, techs, names, active, groupsFailed } = await this._expand(ws, rule);
    if (groupsFailed) return null;
    const members = expanded.people;
    const memberIds = members.map((m) => m.techId);
    const cats = rule.categoryIds || [];
    const ruleId = rule.id || null;
    const sameRule = (id) => (id || LEGACY_RULE_ID) === (ruleId || LEGACY_RULE_ID);

    const rows = memberIds.length && cats.length ? await soft(() => prisma.ticket.findMany({
      where: {
        workspaceId: ws,
        createdAt: { gte: period.start, lte: now },
        assignedTechId: { in: memberIds },
        isNoise: false,
        status: { not: 'Deleted' },
        OR: [{ internalCategoryId: { in: cats } }, { internalSubcategoryId: { in: cats } }],
      },
      select: { id: true, assignedTechId: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
      take: COUNT_ROWS,
    }), []) : [];
    const ids = (rows || []).map((r) => r.id);
    const gone = ids.length ? await soft(() => prisma.ticketLink.findMany({
      where: { ticketId: { in: ids }, kind: { in: ['duplicate_of', 'merged_into'] } },
      select: { ticketId: true },
      take: COUNT_ROWS,
    }), []) : [];
    const goneIds = new Set((gone || []).map((g) => g.ticketId));
    const tickets = (rows || [])
      .filter((r) => !goneIds.has(r.id) && r.id !== Number(excludeTicketId))
      .map((r) => ({ ticketId: r.id, holderId: r.assignedTechId, at: r.createdAt }));

    if (reserve) {
      const counted = new Set(tickets.map((t) => t.ticketId));
      const since = new Date(new Date(now).getTime() - RESERVE_MS);
      const pending = await soft(() => prisma.$queryRaw(Prisma.sql`
        SELECT r.ticket_id AS "ticketId", t.created_at AS "createdAt", r.recommendation -> 'share' -> 'pick' ->> 'techId' AS "techId",
          r.recommendation -> 'share' ->> 'ruleId' AS "ruleId"
        FROM assignment_pipeline_runs r
        JOIN tickets t ON t.id = r.ticket_id
        WHERE r.workspace_id = ${ws} AND r.created_at >= ${since} AND r.decision = 'pending_review'
          AND t.assigned_tech_id IS NULL AND t.created_at >= ${period.start}
          AND r.recommendation -> 'share' ->> 'mode' = 'live'
          AND r.recommendation -> 'share' ->> 'applied' = 'true'
        ORDER BY r.created_at DESC
        LIMIT 200`), []);
      for (const p of pending || []) {
        const ticketId = Number(p.ticketId);
        const techId = Number(p.techId);
        // A pick recorded before rules (no ruleId) belongs to the first rule, 'r1'.
        if (!sameRule(p.ruleId) || counted.has(ticketId) || ticketId === Number(excludeTicketId) || !memberIds.includes(techId)) continue;
        counted.add(ticketId);
        tickets.push({ ticketId, holderId: techId, at: p.createdAt, reserved: true });
      }
      for (const entry of this._ledger.get(ws) || []) {
        if (!sameRule(entry.ruleId) || counted.has(entry.ticketId) || entry.ticketId === Number(excludeTicketId) || !memberIds.includes(entry.techId)) continue;
        if (new Date(entry.createdAt).getTime() < period.start.getTime()) continue;
        counted.add(entry.ticketId);
        tickets.push({ ticketId: entry.ticketId, holderId: entry.techId, at: entry.createdAt, reserved: true });
      }
      tickets.sort((a, b) => new Date(a.at) - new Date(b.at));
    }

    const leaveRows = memberIds.length ? await soft(() => prisma.technicianLeave.findMany({
      where: {
        technicianId: { in: memberIds },
        status: 'APPROVED',
        leaveDate: { gte: new Date(period.start.getTime() - 2 * DAY_MS), lte: new Date(new Date(now).getTime() + 2 * DAY_MS) },
      },
      select: { technicianId: true, leaveDate: true, category: true, leaveTypeName: true, status: true, isFullDay: true, halfDayPart: true, startMinute: true, endMinute: true },
      take: 5000,
    }), []) : [];
    const leavesByTech = new Map(memberIds.map((id) => [id, []]));
    for (const l of leaveRows || []) leavesByTech.get(l.technicianId)?.push(l);

    const last = memberIds.length ? await soft(() => prisma.ticket.groupBy({
      by: ['assignedTechId'],
      where: { workspaceId: ws, assignedTechId: { in: memberIds }, assignedAt: { not: null } },
      _max: { assignedAt: true },
    }), []) : [];
    const lastAssignedAt = new Map();
    for (const row of last || []) {
      const at = row?._max?.assignedAt ? new Date(row._max.assignedAt).getTime() : null;
      if (at) lastAssignedAt.set(row.assignedTechId, at);
    }
    // Picks counted as held (reserved) are the most recent assignment of their person.
    for (const t of tickets) {
      if (!t.reserved) continue;
      const at = new Date(t.at).getTime();
      if (!lastAssignedAt.has(t.holderId) || lastAssignedAt.get(t.holderId) < at) lastAssignedAt.set(t.holderId, at);
    }

    const out = new Map();
    for (const m of members) {
      if (!active.has(m.techId)) out.set(m.techId, 'not active');
      else if (onLeaveAt(leavesByTech.get(m.techId), now, timeZone)) out.set(m.techId, 'on leave');
      else if (handedBack.includes(m.techId)) out.set(m.techId, 'handed this ticket back');
    }

    // QA 10-20 #4: outside their working hours now (their zone, their hours).
    const techById = new Map((techs || []).map((t) => [t.id, t]));
    const notWorking = new Map();
    for (const m of members) {
      if (out.has(m.techId)) continue;
      if (!workingAt(techById.get(m.techId), now, timeZone)) notWorking.set(m.techId, 'outside working hours');
    }

    const ledger = buildLedger({ members, slots: expanded.slots, tickets: tickets.map((t) => ({ holderId: t.holderId, at: t.at })), leavesByTech, timeZone });
    return { timeZone, period, names, out, notWorking, ledger, lastAssignedAt, counted: tickets.length, expanded };
  }

  // ---- the pipeline step -----------------------------------------------------

  /**
   * Called by the pipeline after the AI's verdict, for a run that will
   * auto-assign or wait for a reviewer.
   *
   * @returns {null | { mode, applied:boolean, techId, techName, sentence, record, recommendations?, step }}
   *   null = the rule does not cover this ticket (off, other category, sandbox, error).
   *   Shadow: only `record` (kept on the run). Live + applied: `techId` (auto-assign)
   *   or `recommendations` (suggest-only, the rule's pick first), and a `step`.
   */
  async applyToRun({
    workspaceId, ticketId, runId = null, decision, recommendation = null, aiPick = null, dryRun = false, now = new Date(),
  } = {}) {
    try {
      const ws = Number(workspaceId);
      if (!positive(Number(ticketId)) || SANDBOX_WORKSPACES.includes(ws)) return null;
      if (!['auto_assigned', 'pending_review'].includes(decision)) return null;
      const settings = await this.getSettings(ws);
      if (!settings.rules.some(ruleReady)) return null;

      const saved = await soft(() => prisma.ticket.findUnique({
        where: { id: Number(ticketId) },
        select: { id: true, createdAt: true, internalCategoryId: true, internalSubcategoryId: true },
      }), null);
      const categoryId = Number(recommendation?.internalCategoryId) || saved?.internalCategoryId || null;
      const subcategoryId = Number(recommendation?.internalSubcategoryId) || saved?.internalSubcategoryId || null;
      // The rule switched on for this ticket's category (QA 11-26 #6), with its own mode.
      const rule = ruleFor(settings, { categoryId, subcategoryId });
      if (!rule) return null;

      // A pipeline in dry-run mode never acts: Live behaves as Shadow there.
      const live = rule.mode === 'live' && !dryRun;
      const mode = live ? 'live' : 'shadow';

      return await this._withLock(ws, async () => {
        const handed = await soft(() => prisma.ticketAssignmentEpisode.findMany({
          where: { ticketId: Number(ticketId), endMethod: 'rejected' }, select: { technicianId: true }, take: 50,
        }), []);
        const state = await this._state(ws, {
          rule, now, reserve: live, excludeTicketId: Number(ticketId), handedBack: (handed || []).map((h) => Number(h.technicianId)),
        });
        if (!state) {
          logger.warn('Ticket shares: the rule’s groups could not be read, the AI’s pick stands', { workspaceId: ws, ticketId, runId, ruleId: rule.id });
          return null;
        }
        const result = decide({
          rule, members: state.expanded.people, slots: state.expanded.slots,
          ledger: state.ledger, out: state.out, notWorking: state.notWorking, lastAssignedAt: state.lastAssignedAt, names: state.names, aiPick,
        });
        const applied = live && Boolean(result.techId);
        const techName = result.techId ? state.names.get(result.techId) || null : null;
        const aiName = aiPick?.techName || null;

        const who = `${techName || `Technician ${result.techId}`}, ${result.reason}.`;
        let sentence;
        if (!result.techId) sentence = result.sentence;
        else if (!live) sentence = `Shadow: the share rule would have suggested ${who}${aiName ? ` The AI picked ${aiName}.` : ''}`;
        else if (decision === 'auto_assigned') sentence = `Assigned by the share rule to ${who}${aiName && !result.agreesWithAi ? ` The AI’s first choice was ${aiName}.` : ''}`;
        else sentence = `Suggested first by the share rule: ${who}${aiName && !result.agreesWithAi ? ` The AI’s own first choice, ${aiName}, is second.` : ''}`;

        const record = recordFor({ ...result, sentence }, { rule, mode, applied, period: state.period, aiPick, now });
        if (applied) {
          this._note(ws, { ticketId: Number(ticketId), techId: result.techId, createdAt: saved?.createdAt || now, runId, ruleId: rule.id });
          logger.info('Ticket shares picked the person', { workspaceId: ws, ticketId, runId, ruleId: rule.id, decision, techId: result.techId, aiTechId: aiPick?.techId || null });
        }
        const out = { mode, applied, techId: result.techId, techName, sentence, record, step: null };
        if (applied && decision === 'pending_review') {
          out.recommendations = promoteSuggestion(recommendation?.recommendations, { techId: result.techId, techName, reason: result.reason, aiPick });
        }
        if (live) {
          out.step = {
            stepName: 'share_rule',
            status: 'completed',
            durationMs: 0,
            output: {
              kind: 'share_rule',
              mode,
              applied,
              ruleId: rule.id,
              fromTechId: aiPick?.techId || null,
              fromTechName: aiName,
              toTechId: result.techId || null,
              toTechName: techName,
              message: sentence,
            },
          };
        }
        return out;
      });
    } catch (err) {
      logger.warn('Ticket shares: the rule failed, the AI’s pick stands', { workspaceId, ticketId, runId, error: err.message });
      return null;
    }
  }

  // ---- the preview -------------------------------------------------------------

  /** A saved rule by id; no id = the first rule (the only one before QA 11-26). */
  _rule(settings, ruleId = null) {
    const rules = settings?.rules || [];
    return ruleId ? rules.find((r) => r.id === ruleId) || null : rules[0] || null;
  }

  /**
   * "The next 10 tickets would go to …" for a saved rule or a draft of one
   * (period, categories, people, groups, the rest). Uses this period's real
   * counts and today's leave. A group shows as one subtotal with its members
   * underneath (`sections`).
   */
  async preview(workspaceId, draft = null, { ruleId = null, now = new Date(), count = 10 } = {}) {
    const ws = Number(workspaceId);
    const notReady = { picks: [], out: [], counts: [], sections: [], warnings: [], period: null, ready: false, ruleId };
    const saved = await this.getSettings(ws);
    const base = this._rule(saved, ruleId);
    if (!draft && !base) return notReady;
    const rule = draft ? normalizeRule({ ...(base || {}), ...draft, id: base?.id || null }, base?.id || null) : base;
    if (draft && validateRule({ ...rule, mode: 'off' }).length) return notReady;
    if (!hasShares(rule) || !rule.categoryIds?.length) return notReady;
    const state = await this._state(ws, { rule, now, reserve: rule.mode === 'live' });
    if (!state) return notReady;
    const { expanded } = state;
    const picks = previewSequence({
      members: expanded.people, slots: expanded.slots, ledger: state.ledger, out: state.out, notWorking: state.notWorking, lastAssignedAt: state.lastAssignedAt, count, now,
    });
    const name = (id) => state.names.get(id) || `Technician ${id}`;
    const result = decide({
      rule, members: expanded.people, slots: expanded.slots, ledger: state.ledger, out: state.out, notWorking: state.notWorking, lastAssignedAt: state.lastAssignedAt, names: state.names,
    });
    const person = new Map(expanded.people.map((p) => [p.techId, p]));
    const groupOf = (id) => (person.get(id)?.group ? { group: person.get(id).group } : {});
    const counts = result.people.map((p) => ({
      techId: p.techId, name: p.name, pct: p.pct, count: p.count, target: p.target, slotKey: person.get(p.techId)?.slotKey, ...groupOf(p.techId),
    }));
    return {
      ready: true,
      ruleId: rule.id || null,
      period: { kind: rule.period, key: state.period.key, start: state.period.start.toISOString() },
      picks: picks.map((id) => ({ techId: id, name: name(id), ...groupOf(id) })),
      out: [...state.out, ...state.notWorking].map(([techId, why]) => ({ techId, name: name(techId), why })),
      counts,
      sections: sectionsFor(expanded, counts, { sum: ['count', 'target'] }),
      warnings: expanded.warnings,
      counted: state.counted,
    };
  }

  // ---- the Shadow report -------------------------------------------------------

  /**
   * "How the split worked out" for one rule (no id = the first): its tickets
   * in the window, per person and per group (`sections`), how often the
   * rule's pick matched, recent picks and days away.
   */
  async results(workspaceId, { days = 14, ruleId = null, now = new Date() } = {}) {
    const ws = Number(workspaceId);
    const period = [7, 14, 30].includes(Number(days)) ? Number(days) : 14;
    const settings = await this.getSettings(ws, { fresh: true });
    const timeZone = await this._timeZone(ws);
    const since = new Date(new Date(now).getTime() - period * DAY_MS);
    const rule = this._rule(settings, ruleId);
    const empty = { workspaceId: ws, timeZone, days: period, settings, ruleId: rule?.id || null, rows: [], sections: [], warnings: [], totals: null, events: [] };
    if (!rule || !hasShares(rule) || !rule.categoryIds?.length) return empty;
    const { expanded, dropped, groupsFailed } = await this._expand(ws, rule);
    const warnings = groupsFailed ? ['The groups could not be read just now, so they are left out of this report.'] : expanded.warnings;
    // Review of QA 11-26: a member who went inactive keeps a row (marked), so
    // their tickets in the window still count for the group, not as "outside".
    const members = [...expanded.people, ...dropped];
    const cats = rule.categoryIds;
    if (!members.length) return { ...empty, warnings };

    const tickets = await soft(() => prisma.ticket.findMany({
      where: {
        workspaceId: ws,
        createdAt: { gte: since, lte: now },
        isNoise: false,
        status: { not: 'Deleted' },
        OR: [{ internalCategoryId: { in: cats } }, { internalSubcategoryId: { in: cats } }],
      },
      select: { id: true, assignedTechId: true, assignedBy: true, assignedTech: { select: { name: true } } },
      take: REPORT_ROWS,
    }), []);
    const ticketHolder = new Map((tickets || []).map((t) => [t.id, t.assignedTechId]));
    // QA 10-20 #4: how many the person took themselves (picked from the queue).
    // No rule and no AI decides those, so no formula can steer them.
    const selfPicked = (tickets || []).filter((t) => t.assignedTechId && t.assignedBy && t.assignedTech?.name && t.assignedBy === t.assignedTech.name).length;

    // Only the small `share` object leaves the database, never the whole recommendation.
    const runs = await soft(() => prisma.$queryRaw(Prisma.sql`
      SELECT DISTINCT ON (r.ticket_id) r.id, r.ticket_id AS "ticketId", r.created_at AS "at", r.recommendation -> 'share' AS share
      FROM assignment_pipeline_runs r
      WHERE r.workspace_id = ${ws} AND r.created_at >= ${since} AND r.recommendation -> 'share' IS NOT NULL
      ORDER BY r.ticket_id, r.created_at DESC
      LIMIT ${REPORT_ROWS}`), []);
    const inScope = (runs || []).filter((r) => r.share && ticketHolder.has(Number(r.ticketId)));
    const runRows = inScope.map((r) => ({ ticketId: Number(r.ticketId), share: r.share, holderId: ticketHolder.get(Number(r.ticketId)) ?? null }));

    const names = new Map();
    const techIds = new Set([...members.map((m) => m.techId), ...runRows.map((r) => Number(r.holderId)).filter(positive)]);
    const techs = await soft(() => prisma.technician.findMany({ where: { id: { in: [...techIds] } }, select: { id: true, name: true }, take: 300 }), []);
    for (const t of techs || []) names.set(t.id, t.name);

    const summary = summarizeReport({
      members,
      tickets: (tickets || []).map((t) => ({ id: t.id, holderId: t.assignedTechId })),
      runs: runRows,
      names,
    });

    const recent = [...inScope].sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, EVENT_ROWS);
    const recentIds = recent.map((r) => Number(r.ticketId));
    const refs = recentIds.length ? await soft(() => prisma.ticket.findMany({
      where: { id: { in: recentIds }, workspaceId: ws },
      select: { id: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true },
      take: recentIds.length,
    }), []) : [];
    const refById = new Map((refs || []).map((t) => [t.id, t]));
    const events = recent.map((r) => {
      const t = refById.get(Number(r.ticketId)) || null;
      const holder = ticketHolder.get(Number(r.ticketId)) ?? null;
      return {
        runId: Number(r.id),
        at: r.at,
        mode: r.share.mode || null,
        ticket: t ? { id: t.id, displayRef: ticketDisplayRef(t), subject: t.subject || null } : { id: Number(r.ticketId), displayRef: null, subject: null },
        rulePick: r.share.pick?.name || null,
        aiPick: r.share.aiPick?.name || null,
        wentTo: holder ? (names.get(holder) || `Technician ${holder}`) : null,
        agreed: Boolean(holder && r.share.pick?.techId && Number(r.share.pick.techId) === Number(holder)),
        // QA 12-15 #2: given to a learner by Cross-training, not an override.
        crossTraining: r.share.yieldedTo === 'cross_training',
      };
    });

    // QA 11-06 #4: days away in the window and coming up, so an admin can see
    // why someone's part sits below their share and adjust before a long leave.
    const away = await this._away(ws, summary.rows, { pastDays: period, now });
    const rows = away ? away.rows : summary.rows;

    return {
      ...empty,
      ...summary,
      rows,
      // QA 11-26 #4: each group as a subtotal (its share against what it got) with its members underneath.
      sections: sectionsFor(expanded, rows, { sum: ['got', 'rulePicked', 'ruleMatched'], toMembers: summary.totals.toMembers }),
      warnings,
      availability: away ? away.availability : null,
      totals: summary.totals ? { ...summary.totals, selfPicked } : summary.totals,
      events,
    };
  }

  /**
   * Days away per report row: approved leave the rule treats as out (the same
   * technician_leaves rows as "Out now"; native Availability requests are
   * projected there), on working days from Settings → Business Hours (Mon–Fri
   * when none are set, holidays left out). A part day counts as half.
   * @returns {null | { rows, availability }} null = could not be read; the report shows without it.
   */
  async _away(ws, rows, { pastDays, now = new Date(), aheadDays = AWAY_AHEAD_DAYS } = {}) {
    const techIds = (rows || []).map((r) => Number(r.techId)).filter(positive);
    if (!techIds.length) return null;
    const cal = await soft(() => assigneeAway.workingCalendar(ws), null);
    if (!cal?.isWorkingDay) return null;
    const { today, past, ahead } = awayWindows(now, cal.timezone, { pastDays, aheadDays });
    const leaves = await soft(() => prisma.technicianLeave.findMany({
      where: {
        workspaceId: ws,
        technicianId: { in: techIds },
        status: 'APPROVED',
        leaveDate: { gte: new Date(`${past[0]}T00:00:00Z`), lte: new Date(`${ahead[ahead.length - 1]}T00:00:00Z`) },
      },
      select: { technicianId: true, leaveDate: true, category: true, leaveTypeName: true, status: true, isFullDay: true },
      take: 5000,
    }), null);
    if (!Array.isArray(leaves)) return null;
    const leavesByTech = new Map(techIds.map((id) => [id, []]));
    for (const l of leaves) leavesByTech.get(l.technicianId)?.push(l);
    const pastDates = past.filter((d) => cal.isWorkingDay(d));
    const aheadDates = ahead.filter((d) => cal.isWorkingDay(d));
    const out = summarizeAway({ rows, leavesByTech, pastDates, aheadDates });
    return {
      rows: out.rows,
      availability: {
        today,
        unit: 'working days',
        calendar: cal.fromBusinessHours ? 'business hours' : 'Monday to Friday',
        past: { days: pastDays, from: past[0], to: past[past.length - 1], workingDays: pastDates.length },
        ahead: { days: aheadDays, from: ahead[0], to: ahead[ahead.length - 1], workingDays: aheadDates.length },
        belowShareWithAway: out.belowShareWithAway,
        awaySoon: out.awaySoon,
      },
    };
  }
}

export default new AssignmentSharesService();
