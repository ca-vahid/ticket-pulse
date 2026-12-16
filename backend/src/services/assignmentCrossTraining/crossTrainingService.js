import { Prisma } from '@prisma/client';
import prisma from '../prisma.js';
import settingsRepository from '../settingsRepository.js';
import statusService from '../statusService.js';
import logger from '../../utils/logger.js';
import { ticketDisplayRef } from '../../utils/ticketOrigin.js';
import { countAssignedToday } from '../assignmentTodayCount.js';
import { normalizeLevel, skillFor } from '../assignmentLevelMatch/rules.js';
import { onLeaveAt, periodOf, workingAt } from '../assignmentShares/rules.js';
import {
  OUTCOMES, ELIGIBLE_OUTCOMES, TRAINING_OUTCOMES, applyPatch, decide, finishedReason, lastWeeks, localDate, normalizeSettings,
  priorityOf, promoteSuggestion, recordFor, ruleFor, ruleLabel, ruleReady, skillInCategory, summarizeRuns, toStored, weekOf,
} from './rules.js';

/**
 * Cross-training — the part that reads and remembers (QA 12-15 item 2). The
 * rules are in rules.js (pure).
 *
 * - Settings live in app_settings under `assignment_cross_training_ws<id>`
 *   (no table, no migration): `{ v: 1, seq, rules: [...], history }`. Nothing
 *   stored = no rules = the pipeline step returns null before reading anything,
 *   so a workspace that never switched it on runs exactly as before.
 * - Each run the rule looks at carries `recommendation.crossTraining` (who
 *   would have / did get it and why, the judged level, the rule). The weekly
 *   "1 in N" budget and each learner's weekly count are read back from those
 *   records (latest run per ticket, this week, the same mode), plus decisions
 *   made in this process a moment ago — one decision at a time per workspace.
 * - Live: an automatic assignment goes to the learner; in a suggest-only
 *   workspace the learner is suggested first with the reason, the previous
 *   first choice second.
 * - Learners are never given a ticket while on leave, outside their working
 *   hours, inactive, or after handing this ticket back. A leave or people read
 *   that fails means "do nothing", never "nobody is away".
 *
 * Nothing here may fail an assignment: every public method catches and
 * answers "leave it as it was".
 */

export const settingsKey = (workspaceId) => `assignment_cross_training_ws${Number(workspaceId)}`;
export const SAVE_CONFLICT = 'Someone else changed cross-training a moment ago. Reload to see their change';
const SANDBOX_WORKSPACES = [6, 7, 8, 9];
const SETTINGS_CACHE_MS = 15 * 1000;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const LEDGER_KEEP_MS = 30 * MINUTE_MS;
const LOCK_TIMEOUT_MS = 15 * 1000;
const TERMINAL_BASE = ['Resolved', 'Closed'];
const AUTOMATION_KINDS = ['workflow', 'api', 'automation', 'auto_help'];
const PRIORITY_IDS = { low: 1, medium: 2, high: 3, urgent: 4 };
const ROWS = 5000;

const soft = (fn, fallback = null) => Promise.resolve().then(fn).catch((err) => {
  logger.debug?.(`Cross-training read degraded: ${err.message}`);
  return fallback;
});
const positive = (n) => Number.isInteger(n) && n > 0;
const toId = (v) => { const n = Number(v); return positive(n) ? n : null; };

class CrossTrainingService {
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
    const raw = await Promise.resolve().then(() => settingsRepository.get(settingsKey(ws))).catch(() => { failed = true; return null; });
    // Settings that could not be read are "off" for this decision.
    if (failed) return { ...normalizeSettings(null), unreadable: true };
    const value = normalizeSettings(raw);
    this._settingsCache.set(ws, { at: Date.now(), value });
    return value;
  }

  /** Should the AI be asked for the level a request needs (for this rule's sake)? */
  async isActive(workspaceId) {
    try {
      if (SANDBOX_WORKSPACES.includes(Number(workspaceId))) return false;
      return (await this.getSettings(workspaceId)).rules.some(ruleReady);
    } catch {
      return false;
    }
  }

  /** People who can learn (active members) and the categories, for the editor and the checks. */
  async options(workspaceId) {
    const ws = Number(workspaceId);
    const people = await soft(() => prisma.technician.findMany({
      where: { workspaceId: ws, isActive: true },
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
    return { people: (people || []).map((p) => ({ id: p.id, name: p.name })), categories };
  }

  /**
   * `{ rule }` adds (no id) or changes a rule, `{ removeRuleId }` removes one.
   * `expectedUpdatedAt` (what the editor loaded) must still be the stored one.
   * @returns {{ settings, changes, errors, ruleId, conflict? }}
   */
  async saveSettings(workspaceId, patch = {}, { by = null, now = new Date(), expectedUpdatedAt } = {}) {
    const ws = Number(workspaceId);
    if (SANDBOX_WORKSPACES.includes(ws)) {
      return { settings: await this.getSettings(ws, { fresh: true }), changes: [], errors: ['Cross-training is not available in an integration sandbox'], ruleId: null };
    }
    return this._withLock(ws, async () => {
      const current = await this.getSettings(ws, { fresh: true });
      if (current.unreadable) return { settings: current, changes: [], errors: ['The current settings could not be read; nothing was saved'], ruleId: null };
      if (expectedUpdatedAt !== undefined && (expectedUpdatedAt || null) !== (current.updatedAt || null)) {
        return { settings: current, changes: [], errors: [SAVE_CONFLICT], ruleId: null, conflict: true };
      }
      const { people, categories } = await this.options(ws);
      const validTechIds = new Set(people.map((p) => p.id));
      const validCategoryIds = new Set(categories.flatMap((c) => [c.id, ...c.subcategories.map((s) => s.id)]));
      const parentOf = new Map(categories.flatMap((c) => c.subcategories.map((s) => [s.id, c.id])));
      const categoryNames = new Map(categories.flatMap((c) => [[c.id, c.name], ...c.subcategories.map((s) => [s.id, s.name])]));
      const { next, changes, errors, ruleId } = applyPatch(current, patch, { by, now, validTechIds, validCategoryIds, parentOf, categoryNames });
      if (errors.length) return { settings: current, changes: [], errors, ruleId: null };
      if (changes.length) {
        await settingsRepository.set(settingsKey(ws), JSON.stringify(toStored(next)));
        logger.info('Cross-training settings saved', { workspaceId: ws, by, ruleId, modes: next.rules.map((r) => `${r.id}:${r.mode}`), changes: changes.map((c) => c.field) });
      }
      this._settingsCache.delete(ws);
      return { settings: await this.getSettings(ws, { fresh: true }), changes, errors: [], ruleId: ruleId || null };
    });
  }

  // ---- the lock and the in-process ledger -----------------------------------

  _note(workspaceId, entry) {
    const ws = Number(workspaceId);
    const cutoff = Date.now() - LEDGER_KEEP_MS;
    const list = (this._ledger.get(ws) || []).filter((e) => e.noted >= cutoff && e.ticketId !== entry.ticketId);
    list.push({ ...entry, noted: Date.now() });
    this._ledger.set(ws, list);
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

  async _terminalStatuses(ws) {
    const rows = await soft(() => statusService.listStatuses(ws, { includeInactive: true }), []);
    const names = (Array.isArray(rows) ? rows : []).filter((r) => TERMINAL_BASE.includes(r.baseStatus)).map((r) => r.name);
    return [...new Set([...names, ...TERMINAL_BASE])];
  }

  /** The ticket's most specific category, named, for the sentence. */
  async _category(ws, { categoryId, subcategoryId }) {
    const id = subcategoryId || categoryId;
    if (!id) return null;
    const row = await soft(() => prisma.competencyCategory.findFirst({ where: { id, workspaceId: ws }, select: { id: true, name: true } }), null);
    return { id, name: row?.name || null };
  }

  /**
   * This week's decisions of one rule, in one mode: how many routine tickets
   * it saw, how many went to learners, and each learner's count.
   */
  async _cadence(ws, rule, { period, mode, excludeTicketId = null }) {
    const rows = await prisma.$queryRaw(Prisma.sql`
      SELECT DISTINCT ON (r.ticket_id) r.ticket_id AS "ticketId", r.created_at AS "at",
        r.recommendation -> 'crossTraining' ->> 'outcome' AS "outcome",
        r.recommendation -> 'crossTraining' ->> 'mode' AS "mode",
        r.recommendation -> 'crossTraining' -> 'pick' ->> 'techId' AS "techId"
      FROM assignment_pipeline_runs r
      WHERE r.workspace_id = ${ws} AND r.created_at >= ${period.start}
        AND r.recommendation -> 'crossTraining' ->> 'ruleId' = ${rule.id}
      ORDER BY r.ticket_id, r.created_at DESC
      LIMIT ${ROWS}`);
    const byTicket = new Map();
    for (const r of rows || []) {
      byTicket.set(Number(r.ticketId), { outcome: r.outcome, mode: r.mode, techId: toId(r.techId), at: new Date(r.at).getTime() });
    }
    // Decisions made here a moment ago, not saved on their run yet.
    for (const e of this._ledger.get(ws) || []) {
      if (e.ruleId !== rule.id || new Date(e.at).getTime() < period.start.getTime()) continue;
      byTicket.set(e.ticketId, { outcome: e.outcome, mode: e.mode, techId: e.techId, at: new Date(e.at).getTime() });
    }
    let eligibleSeen = 0;
    let trained = 0;
    const turns = new Map();
    const last = new Map();
    for (const [ticketId, d] of byTicket) {
      if (ticketId === Number(excludeTicketId) || d.mode !== mode) continue;
      if (ELIGIBLE_OUTCOMES.includes(d.outcome)) eligibleSeen += 1;
      if (TRAINING_OUTCOMES.includes(d.outcome) && d.techId) {
        trained += 1;
        turns.set(d.techId, (turns.get(d.techId) || 0) + 1);
        if (!last.has(d.techId) || last.get(d.techId) < d.at) last.set(d.techId, d.at);
      }
    }
    return { eligibleSeen, trained, turns, last };
  }

  /** Closed tickets the learners hold in the rule's categories (what the skills learner counts). */
  async _closedTickets(ws, ids, categoryIds) {
    if (!ids.length || !categoryIds.length) return [];
    const statuses = await this._terminalStatuses(ws);
    const rows = await soft(() => prisma.ticket.findMany({
      where: {
        workspaceId: ws,
        assignedTechId: { in: ids },
        status: { in: statuses },
        isNoise: false,
        OR: [{ internalCategoryId: { in: categoryIds } }, { internalSubcategoryId: { in: categoryIds } }],
      },
      select: {
        id: true, assignedTechId: true, internalCategoryId: true, internalSubcategoryId: true, closedAt: true, resolvedAt: true, updatedAt: true,
        resolvedByKind: true, resolutionReason: true,
      },
      take: ROWS,
    }), []);
    return (rows || [])
      .filter((t) => t.resolutionReason !== 'duplicate' && !AUTOMATION_KINDS.includes(String(t.resolvedByKind || '')))
      .map((t) => ({
        id: t.id,
        techId: t.assignedTechId,
        categoryId: t.internalCategoryId,
        subcategoryId: t.internalSubcategoryId,
        at: new Date(t.closedAt || t.resolvedAt || t.updatedAt || 0).getTime(),
      }));
  }

  /** Everything decide() needs about each learner on the rule, as of `now`. Throws when people or leave cannot be read. */
  async _learners(ws, rule, { ticketId, categoryId, subcategoryId, now, timeZone, cadence }) {
    const ids = rule.learners.map((l) => l.techId);
    const thisTicket = toId(ticketId);
    const catIds = [categoryId, subcategoryId].filter(Boolean);
    const [techs, skills, leaves, rejections, today, closed] = await Promise.all([
      prisma.technician.findMany({
        where: { id: { in: ids }, workspaceId: ws },
        select: { id: true, name: true, isActive: true, timezone: true, workStartTime: true, workEndTime: true },
      }),
      catIds.length ? prisma.technicianCompetency.findMany({
        where: { workspaceId: ws, technicianId: { in: ids }, competencyCategoryId: { in: catIds } },
        select: { technicianId: true, competencyCategoryId: true, proficiencyLevel: true },
      }) : [],
      prisma.technicianLeave.findMany({
        where: {
          technicianId: { in: ids },
          status: 'APPROVED',
          leaveDate: { gte: new Date(now.getTime() - 2 * DAY_MS), lte: new Date(now.getTime() + 2 * DAY_MS) },
        },
        select: { technicianId: true, leaveDate: true, category: true, leaveTypeName: true, status: true, isFullDay: true, halfDayPart: true, startMinute: true, endMinute: true },
        take: 2000,
      }),
      thisTicket ? prisma.ticketAssignmentEpisode.findMany({ where: { ticketId: thisTicket, endMethod: 'rejected' }, select: { technicianId: true } }) : [],
      soft(() => countAssignedToday({ workspaceId: ws, technicianIds: ids, timezone: timeZone, now, excludeTicketId: thisTicket }), new Map()),
      this._closedTickets(ws, ids, rule.categoryIds),
    ]);
    const byId = new Map((techs || []).map((t) => [t.id, t]));
    const skillsBy = new Map();
    for (const s of skills || []) {
      if (!skillsBy.has(s.technicianId)) skillsBy.set(s.technicianId, []);
      skillsBy.get(s.technicianId).push({ categoryId: s.competencyCategoryId, level: s.proficiencyLevel });
    }
    const leavesBy = new Map(ids.map((id) => [id, []]));
    for (const l of leaves || []) leavesBy.get(l.technicianId)?.push(l);
    const rejected = new Set((rejections || []).map((r) => r.technicianId));
    const todayStr = localDate(now, timeZone);

    return rule.learners.map((l) => {
      const t = byId.get(l.techId) || null;
      const skill = skillFor(skillsBy.get(l.techId) || [], { categoryId, subcategoryId });
      const mine = (closed || []).filter((c) => c.techId === l.techId);
      const closedHere = mine.filter((c) => (subcategoryId ? c.subcategoryId === subcategoryId : c.categoryId === categoryId)).length;
      const since = Date.parse(l.since || rule.enabledSince || '') || null;
      const closedWhileLearning = since ? mine.filter((c) => c.at >= since).length : mine.length;
      return {
        techId: l.techId,
        techName: t?.name || null,
        active: Boolean(t) && t.isActive !== false,
        onLeave: onLeaveAt(leavesBy.get(l.techId), now, timeZone),
        working: t ? workingAt(t, now, timeZone) : false,
        rejected: rejected.has(l.techId),
        turns: cadence.turns.get(l.techId) || 0,
        skill: skill ? { level: skill.level, num: skill.num } : null,
        closedHere,
        closedWhileLearning,
        today: today?.get?.(l.techId) || 0,
        lastTrainedAt: cadence.last.has(l.techId) ? cadence.last.get(l.techId) : null,
        finished: finishedReason(rule, { skillNum: skill?.num || 0, closedWhileLearning, today: todayStr }),
      };
    });
  }

  // ---- the pipeline step -----------------------------------------------------

  /**
   * Called by the pipeline after the share and follow-up rules, for a run that
   * will auto-assign or wait for a reviewer.
   *
   * @param {object} p
   * @param {{techId, techName?, source?}} p.pick  who gets the ticket without this rule
   * @param {{techId, techName?}} p.aiPick          the AI's own first choice
   * @param {string|null} p.lockedBy               an earlier rule that chose (urgent, escalation, follow-up): record only
   * @returns {null | { mode, applied, techId, techName, sentence, record, step, recommendations? }}
   *   null = no rule covers this ticket (off, other category, sandbox, error): nothing recorded.
   */
  async guard({
    workspaceId, ticketId, runId = null, decision, recommendation = null, pick = null, aiPick = null, lockedBy = null, dryRun = false, now = new Date(),
  } = {}) {
    try {
      const ws = Number(workspaceId);
      const id = toId(ticketId);
      if (!id || SANDBOX_WORKSPACES.includes(ws)) return null;
      if (!['auto_assigned', 'pending_review'].includes(decision)) return null;
      const settings = await this.getSettings(ws);
      if (!settings.rules.some(ruleReady)) return null;

      const saved = await soft(() => prisma.ticket.findUnique({
        where: { id },
        select: { id: true, internalCategoryId: true, internalSubcategoryId: true, priority: true, assessedPriorityId: true },
      }), null);
      const categoryId = toId(recommendation?.internalCategoryId) || toId(saved?.internalCategoryId);
      const subcategoryId = toId(recommendation?.internalSubcategoryId) || toId(saved?.internalSubcategoryId);
      const rule = ruleFor(settings, { categoryId, subcategoryId });
      if (!rule) return null;

      const live = rule.mode === 'live' && !dryRun;
      const mode = live ? 'live' : 'shadow';
      const requiredLevel = normalizeLevel(recommendation?.requiredLevel);
      const priorityId = priorityOf(
        PRIORITY_IDS[String(recommendation?.assessedPriority || '').trim().toLowerCase()],
        recommendation?.assessedPriorityId, saved?.assessedPriorityId, saved?.priority,
      );
      const category = await this._category(ws, { categoryId, subcategoryId });
      const from = pick?.techId ? { techId: Number(pick.techId), techName: pick.techName || null, source: pick.source || 'ai' } : null;
      const base = {
        rule, mode, requiredLevel, requiredLevelReason: recommendation?.requiredLevelReason || null, priorityId, category, from, aiPick, now,
      };
      const recordOnly = (result) => ({ mode, applied: false, techId: null, techName: null, sentence: null, record: recordFor(result, base), step: null });

      if (lockedBy) {
        return recordOnly({ outcome: OUTCOMES.YIELDED, eligible: false, techId: null, considered: [], sentence: `Left as the ${lockedBy} chose.` });
      }
      // The gates that need no learner data: priority, no level, above routine.
      const gate = decide({ rule, requiredLevel, priorityId, learners: [], cadence: {} });
      if ([OUTCOMES.PRIORITY, OUTCOMES.NO_LEVEL, OUTCOMES.NOT_ROUTINE].includes(gate.outcome)) return recordOnly(gate);

      return await this._withLock(ws, async () => {
        const timeZone = await this._timeZone(ws);
        const period = periodOf(now, 'week', timeZone);
        const cadence = await this._cadence(ws, rule, { period, mode, excludeTicketId: id });
        const learners = await this._learners(ws, rule, { ticketId: id, categoryId, subcategoryId, now, timeZone, cadence });
        const result = decide({ rule, requiredLevel, priorityId, pick: from, learners, cadence, categoryName: category?.name || null });
        const applied = live && result.outcome === OUTCOMES.TRAINED && Boolean(result.techId);
        let sentence = result.sentence;
        if (result.outcome === OUTCOMES.TRAINED && !live) sentence = `Shadow: would go to ${result.techName || `Technician ${result.techId}`}. ${result.sentence}`;
        const record = recordFor({ ...result, sentence }, { ...base, applied, cadence, period });
        if (result.eligible) {
          this._note(ws, {
            ticketId: id, ruleId: rule.id, mode, outcome: result.outcome, at: now.toISOString(),
            techId: TRAINING_OUTCOMES.includes(result.outcome) ? result.techId : null,
          });
        }
        const out = { mode, applied, techId: applied ? result.techId : null, techName: applied ? result.techName : null, sentence: applied ? result.sentence : null, record, step: null };
        if (applied && decision === 'pending_review') {
          out.recommendations = promoteSuggestion(recommendation?.recommendations, { techId: result.techId, techName: result.techName, sentence: result.sentence });
        }
        if (result.outcome === OUTCOMES.TRAINED) {
          out.step = {
            stepName: 'cross_training',
            status: 'completed',
            durationMs: 0,
            output: {
              kind: 'cross_training', mode, applied, ruleId: rule.id, requiredLevel,
              fromTechId: from?.techId || null, fromTechName: from?.techName || null, fromSource: from?.source || null,
              toTechId: result.techId, toTechName: result.techName || null, sentence,
            },
          };
          logger.info(`Cross-training ${applied ? 'gave' : 'would give'} ticket ${id} to a learner`, {
            workspaceId: ws, runId, ruleId: rule.id, mode, decision, from: from?.techId || null, to: result.techId, requiredLevel,
          });
        }
        return out;
      });
    } catch (err) {
      logger.warn('Cross-training failed - assignment unchanged', { workspaceId, ticketId, runId, error: err.message });
      return null;
    }
  }

  // ---- the report -------------------------------------------------------------

  /** The runs the rules looked at (latest per ticket), next to who really holds each ticket. */
  async results(workspaceId, { days = 14, now = new Date() } = {}) {
    const ws = Number(workspaceId);
    const window = [7, 14, 30].includes(Number(days)) ? Number(days) : 14;
    const settings = await this.getSettings(ws, { fresh: true });
    const since = new Date(new Date(now).getTime() - window * DAY_MS);
    const rows = await soft(() => prisma.$queryRaw(Prisma.sql`
      SELECT r.id AS "runId", r.ticket_id AS "ticketId", r.created_at AS "at", r.decision,
        r.recommendation -> 'crossTraining' AS "crossTraining",
        t.subject, t.origin, t.native_number AS "nativeNumber", t.freshservice_ticket_id::text AS "fsId", t.assigned_tech_id AS "holderId"
      FROM assignment_pipeline_runs r
      JOIN tickets t ON t.id = r.ticket_id
      WHERE r.workspace_id = ${ws} AND r.created_at >= ${since} AND r.recommendation ? 'crossTraining'
      ORDER BY r.created_at DESC
      LIMIT 600`), []);
    const seen = new Set();
    const latest = [];
    for (const r of rows || []) {
      const ticketId = Number(r.ticketId);
      if (seen.has(ticketId) || !r.crossTraining) continue;
      seen.add(ticketId);
      latest.push({ ...r, ticketId, holderId: toId(r.holderId) });
    }
    const holderIds = [...new Set(latest.map((r) => r.holderId).filter(Boolean))];
    const holders = holderIds.length ? await soft(() => prisma.technician.findMany({ where: { id: { in: holderIds } }, select: { id: true, name: true } }), []) : [];
    const holderName = new Map((holders || []).map((t) => [t.id, t.name]));
    const runs = latest.map((r) => ({
      runId: Number(r.runId),
      ticketId: r.ticketId,
      ref: ticketDisplayRef({ id: r.ticketId, origin: r.origin, nativeNumber: r.nativeNumber, freshserviceTicketId: r.fsId }),
      subject: r.subject || null,
      at: r.at,
      decision: r.decision,
      holder: r.holderId ? { techId: r.holderId, name: holderName.get(r.holderId) || null } : null,
      ...r.crossTraining,
    }));
    return { settings, days: window, tally: summarizeRuns(runs.map((r) => ({ crossTraining: r, holderId: r.holder?.techId || null }))), runs: runs.slice(0, 200) };
  }

  /**
   * Is learning happening? Per rule, per learner and category: tickets
   * received and closed while learning (weekly, the last `weeks` weeks), the
   * skill now and when it last changed, the rule's training picks, and whether
   * the end condition is met. Learners in name order — never a ranking.
   */
  async progress(workspaceId, { weeks = 8, now = new Date() } = {}) {
    const ws = Number(workspaceId);
    const span = Math.min(Math.max(Number(weeks) || 8, 4), 26);
    const settings = await this.getSettings(ws, { fresh: true });
    const timeZone = await this._timeZone(ws);
    const today = localDate(now, timeZone);
    const weekList = lastWeeks(today, span);
    const rules = settings.rules.filter((r) => r.learners.length && r.categoryIds.length);
    if (!rules.length) return { weeks: weekList, timeZone, rules: [] };

    const ids = [...new Set(rules.flatMap((r) => r.learners.map((l) => l.techId)))];
    const cats = [...new Set(rules.flatMap((r) => r.categoryIds))];
    const sinceOf = (rule, l) => Date.parse(l.since || rule.enabledSince || '') || null;
    const starts = rules.flatMap((r) => r.learners.map((l) => sinceOf(r, l))).filter(Boolean);
    const floor = new Date(now.getTime() - 365 * DAY_MS);
    const from = new Date(Math.max(floor.getTime(), Math.min(Date.parse(`${weekList[0]}T00:00:00Z`) - DAY_MS, ...(starts.length ? starts : [now.getTime()]))));

    const catRows = await soft(() => prisma.competencyCategory.findMany({
      where: { workspaceId: ws, OR: [{ id: { in: cats } }, { parentId: { in: cats } }] },
      select: { id: true, name: true, parentId: true },
      take: 1000,
    }), []);
    const catName = new Map((catRows || []).map((c) => [c.id, c.name]));
    const subsOf = new Map();
    for (const c of catRows || []) {
      if (!c.parentId) continue;
      if (!subsOf.has(c.parentId)) subsOf.set(c.parentId, []);
      subsOf.get(c.parentId).push(c.id);
    }
    const skillCats = [...new Set([...cats, ...[...subsOf.values()].flat()])];

    const [people, skills, received, closed, picks] = await Promise.all([
      soft(() => prisma.technician.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, isActive: true } }), []),
      soft(() => prisma.technicianCompetency.findMany({
        where: { workspaceId: ws, technicianId: { in: ids }, competencyCategoryId: { in: skillCats } },
        select: { technicianId: true, competencyCategoryId: true, proficiencyLevel: true, notes: true, createdAt: true, updatedAt: true },
      }), []),
      soft(() => prisma.$queryRaw(Prisma.sql`
        SELECT e.technician_id AS "techId", e.ticket_id AS "ticketId", MIN(e.started_at) AS "at",
          t.internal_category_id AS "categoryId", t.internal_subcategory_id AS "subcategoryId"
        FROM ticket_assignment_episodes e
        JOIN tickets t ON t.id = e.ticket_id
        WHERE e.workspace_id = ${ws} AND e.technician_id = ANY(${ids}::int[]) AND e.started_at >= ${from}
          AND (t.internal_category_id = ANY(${cats}::int[]) OR t.internal_subcategory_id = ANY(${cats}::int[]))
        GROUP BY e.technician_id, e.ticket_id, t.internal_category_id, t.internal_subcategory_id
        LIMIT ${ROWS}`), []),
      this._closedTickets(ws, ids, cats),
      soft(() => prisma.$queryRaw(Prisma.sql`
        SELECT DISTINCT ON (r.ticket_id) r.ticket_id AS "ticketId", r.created_at AS "at",
          r.recommendation -> 'crossTraining' ->> 'ruleId' AS "ruleId",
          r.recommendation -> 'crossTraining' ->> 'mode' AS "mode",
          r.recommendation -> 'crossTraining' -> 'pick' ->> 'techId' AS "techId"
        FROM assignment_pipeline_runs r
        WHERE r.workspace_id = ${ws} AND r.created_at >= ${from}
          AND r.recommendation -> 'crossTraining' -> 'pick' ->> 'techId' IS NOT NULL
        ORDER BY r.ticket_id, r.created_at DESC
        LIMIT ${ROWS}`), []),
    ]);
    const nameOf = new Map((people || []).map((p) => [p.id, p.name]));
    const activeOf = new Map((people || []).map((p) => [p.id, p.isActive !== false]));
    const skillRows = new Map();
    for (const s of skills || []) {
      if (!skillRows.has(s.technicianId)) skillRows.set(s.technicianId, []);
      skillRows.get(s.technicianId).push({
        categoryId: s.competencyCategoryId,
        name: catName.get(s.competencyCategoryId) || null,
        level: s.proficiencyLevel,
        auto: typeof s.notes === 'string' && s.notes.startsWith('Auto-created'),
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      });
    }
    const inCategory = (row, categoryId) => row.categoryId === categoryId || row.subcategoryId === categoryId;
    const weekKey = (ms) => weekOf(localDate(new Date(ms), timeZone));
    const receivedRows = (received || []).map((r) => ({
      techId: Number(r.techId), ticketId: Number(r.ticketId), at: new Date(r.at).getTime(), categoryId: toId(r.categoryId), subcategoryId: toId(r.subcategoryId),
    }));

    const out = rules.map((rule) => {
      const learners = rule.learners.map((l) => {
        const since = sinceOf(rule, l);
        const mineReceived = receivedRows.filter((r) => r.techId === l.techId && (!since || r.at >= since));
        const mineClosed = (closed || []).filter((c) => c.techId === l.techId && (!since || c.at >= since));
        const mineRows = skillRows.get(l.techId) || [];
        const closedWhileLearning = mineClosed.filter((c) => rule.categoryIds.some((id) => inCategory(c, id))).length;
        const categories = rule.categoryIds.map((categoryId) => {
          const got = mineReceived.filter((r) => inCategory(r, categoryId));
          const done = mineClosed.filter((c) => inCategory(c, categoryId));
          const skill = skillInCategory(mineRows, categoryId, subsOf);
          const weekly = weekList.map((week) => ({
            week,
            received: got.filter((r) => weekKey(r.at) === week).length,
            closed: done.filter((c) => weekKey(c.at) === week).length,
          }));
          return {
            categoryId,
            name: catName.get(categoryId) || null,
            skill: skill ? {
              level: skill.level, auto: skill.auto, inSubcategory: skill.inSubcategory, subcategory: skill.inSubcategory ? skill.name : null,
              changedAt: skill.updatedAt || skill.createdAt || null,
            } : null,
            received: got.length,
            closed: done.length,
            weekly,
            finished: finishedReason(rule, { skillNum: skill?.num || 0, closedWhileLearning, today }),
          };
        });
        const myPicks = (picks || []).filter((p) => p.ruleId === rule.id && toId(p.techId) === l.techId && (!since || new Date(p.at).getTime() >= since));
        return {
          techId: l.techId,
          name: nameOf.get(l.techId) || `Technician ${l.techId}`,
          active: activeOf.get(l.techId) !== false,
          since: l.since || rule.enabledSince || null,
          closedWhileLearning,
          picks: { live: myPicks.filter((p) => p.mode === 'live').length, shadow: myPicks.filter((p) => p.mode === 'shadow').length },
          finished: categories.length > 0 && categories.every((c) => c.finished),
          categories,
        };
      }).sort((a, b) => a.name.localeCompare(b.name));
      return {
        id: rule.id, name: rule.name || null, label: ruleLabel(rule, catName), mode: rule.mode, end: rule.end, maxLevel: rule.maxLevel,
        learners,
      };
    });
    return { weeks: weekList, timeZone, rules: out };
  }
}

export default new CrossTrainingService();
