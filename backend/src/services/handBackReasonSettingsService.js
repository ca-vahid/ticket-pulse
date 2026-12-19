import prisma from './prisma.js';
import settingsRepository from './settingsRepository.js';
import logger from '../utils/logger.js';
import { ValidationError } from '../utils/errors.js';

/**
 * The hand-back reason question, per workspace (QA 12-18 #5).
 *
 * Every change of agent asks "Why are you handing this back?" (the one
 * HandBackReasonDialog). A workspace admin now decides how firmly:
 *
 *   ask        Always ask why (today's behaviour: the person giving up their
 *              own ticket must answer; a coordinator moving someone else's may
 *              Skip).
 *   skip_all   Ask, but anyone can Skip.
 *   skip_some  Ask, but the listed people can Skip (as well as today's rule).
 *   off        Don't ask: the change goes through and is recorded with the
 *              reason code `not_asked`.
 *
 * `showAdvancedTeam` offers "Escalate to an advanced team" when a ticket goes
 * back to the queue. Escalate asks the AI for someone at a higher competency
 * level in the ticket's category, so it only means something where somebody is
 * rated advanced or expert; with nothing stored, that is the default.
 *
 * Stored as JSON in app_settings `handback_reason_ws<N>` (no table, no
 * migration). Skipped / not asked are "no reason given" everywhere that reads
 * reasons (ticketHandBackService.isRealReason).
 */

export const MODES = Object.freeze(['ask', 'skip_all', 'skip_some', 'off']);
export const DEFAULT_MODE = 'ask';
export const MAX_SKIP_PEOPLE = 200;
export const settingKey = (workspaceId) => `handback_reason_ws${Number(workspaceId) || 0}`;
const CACHE_MS = 15 * 1000;
const ADVANCED_LEVELS = ['advanced', 'expert', 'Advanced', 'Expert', 'ADVANCED', 'EXPERT'];

const positiveInt = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** The stored value, read leniently (bad JSON or fields fall back to the defaults). Pure. */
export function parseStored(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return null; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const mode = MODES.includes(value.mode) ? value.mode : DEFAULT_MODE;
  const skipTechIds = Array.isArray(value.skipTechIds)
    ? [...new Set(value.skipTechIds.map(positiveInt).filter(Boolean))].slice(0, MAX_SKIP_PEOPLE)
    : [];
  const showAdvancedTeam = typeof value.showAdvancedTeam === 'boolean' ? value.showAdvancedTeam : null;
  return { mode, skipTechIds, showAdvancedTeam };
}

/**
 * Check what an admin sent. Returns the clean settings or throws a
 * ValidationError in plain words. Pure.
 */
export function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ValidationError('Send the hand-back settings as { mode, skipTechIds, showAdvancedTeam }.');
  }
  if (!MODES.includes(input.mode)) {
    throw new ValidationError(`Choose how to ask: one of ${MODES.join(', ')}.`);
  }
  const rawIds = input.skipTechIds === undefined || input.skipTechIds === null ? [] : input.skipTechIds;
  if (!Array.isArray(rawIds)) throw new ValidationError('The people who can skip must be a list.');
  const ids = [];
  for (const v of rawIds) {
    const id = positiveInt(v);
    if (!id) throw new ValidationError('One of the people who can skip could not be read.');
    if (!ids.includes(id)) ids.push(id);
  }
  if (ids.length > MAX_SKIP_PEOPLE) throw new ValidationError(`At most ${MAX_SKIP_PEOPLE} people can skip.`);
  if (input.mode === 'skip_some' && !ids.length) {
    throw new ValidationError('Pick at least one person who can skip, or choose another option.');
  }
  if (typeof input.showAdvancedTeam !== 'boolean') {
    throw new ValidationError('Say whether to offer "Escalate to an advanced team" (true or false).');
  }
  // The list only matters for skip_some; it is kept for the others so an
  // admin who flips modes does not lose it.
  return { mode: input.mode, skipTechIds: ids, showAdvancedTeam: input.showAdvancedTeam };
}

/**
 * What the dialog does for one person. Pure.
 * { mode, ask, canSkip, showAdvancedTeam }: `ask` false = no dialog (not_asked);
 * `canSkip` true = Skip is offered even on their own ticket.
 */
export function policyFor(settings, technicianId = null) {
  const s = settings || { mode: DEFAULT_MODE, skipTechIds: [], showAdvancedTeam: true };
  const me = positiveInt(technicianId);
  const canSkip = s.mode === 'skip_all' || (s.mode === 'skip_some' && Boolean(me) && s.skipTechIds.includes(me));
  return { mode: s.mode, ask: s.mode !== 'off', canSkip, showAdvancedTeam: s.showAdvancedTeam !== false };
}

/** Plain words for a mode (the audit row, the log). */
export const MODE_WORDS = Object.freeze({
  ask: 'Always ask why',
  skip_all: 'Ask, but anyone can skip',
  skip_some: 'Ask, but these people can skip',
  off: "Don't ask",
});

/**
 * Server-side trust (review round 1): what a client sends is checked against
 * the workspace's setting. `not_asked` only stands where the mode is "Don't
 * ask" (anywhere else it is a plain Skip); Escalate is refused where it is
 * not offered. Pure: `settings` from get().
 */
export function applyPolicyToHandBack(handBack, settings) {
  if (!handBack) return handBack;
  const s = settings || { mode: DEFAULT_MODE, showAdvancedTeam: true };
  if (handBack.code === 'not_asked' && s.mode !== 'off') return { ...handBack, code: 'skipped', note: null };
  if (handBack.code === 'escalate' && s.showAdvancedTeam === false) {
    throw new ValidationError('Escalate to an advanced team is switched off in this workspace. Choose another reason.');
  }
  return handBack;
}

class HandBackReasonSettingsService {
  constructor() {
    this._cache = new Map();
  }

  _reset() { this._cache.clear(); }

  /**
   * Does anyone active here hold an advanced or expert competency? The
   * default for showAdvancedTeam. A failed read says yes (today's behaviour:
   * Escalate was always offered).
   */
  async hasAdvancedPeople(workspaceId) {
    const row = await Promise.resolve()
      .then(() => prisma.technicianCompetency.findFirst({
        where: {
          workspaceId: Number(workspaceId),
          proficiencyLevel: { in: ADVANCED_LEVELS },
          technician: { isActive: true },
        },
        select: { id: true },
      }))
      .catch(() => undefined);
    return row === undefined ? true : Boolean(row);
  }

  /** The workspace's settings, defaults filled in. { mode, skipTechIds, showAdvancedTeam, stored }. Never throws. */
  async get(workspaceId, { fresh = false } = {}) {
    const ws = Number(workspaceId);
    const hit = this._cache.get(ws);
    if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    const raw = await Promise.resolve().then(() => settingsRepository.get(settingKey(ws))).catch(() => null);
    const stored = parseStored(raw);
    const value = {
      mode: stored?.mode || DEFAULT_MODE,
      skipTechIds: stored?.skipTechIds || [],
      showAdvancedTeam: stored?.showAdvancedTeam ?? await this.hasAdvancedPeople(ws),
      stored: Boolean(stored),
    };
    this._cache.set(ws, { at: Date.now(), value });
    return value;
  }

  /** applyPolicyToHandBack with this workspace's setting (a failed read: the defaults). */
  async enforce(workspaceId, handBack) {
    if (!handBack || !['not_asked', 'escalate'].includes(handBack.code)) return handBack;
    const settings = await this.get(workspaceId).catch(() => null);
    return applyPolicyToHandBack(handBack, settings);
  }

  /** The dialog's policy for one person in this workspace. Never throws. */
  async policy(workspaceId, technicianId = null) {
    try {
      return policyFor(await this.get(workspaceId), technicianId);
    } catch {
      return policyFor(null, technicianId);
    }
  }

  /**
   * Save an admin's change. Validates, keeps only people of this workspace,
   * stores, and records the change in Access history. Returns the new settings.
   */
  async save(workspaceId, input, { actorEmail = null } = {}) {
    const ws = Number(workspaceId);
    const clean = validateInput(input);
    if (clean.skipTechIds.length) {
      const found = await prisma.technician.findMany({
        where: { workspaceId: ws, id: { in: clean.skipTechIds } },
        select: { id: true },
      });
      const known = new Set(found.map((t) => t.id));
      if (clean.skipTechIds.some((id) => !known.has(id))) {
        throw new ValidationError('One of the people who can skip is not in this workspace.');
      }
    }
    const before = await this.get(ws, { fresh: true });
    await settingsRepository.set(settingKey(ws), JSON.stringify(clean));
    this._cache.delete(ws);
    const after = await this.get(ws, { fresh: true });
    const { recordAccessEvent, ACTIONS } = await import('./accessAuditService.js');
    await recordAccessEvent({
      workspaceId: ws,
      actorEmail,
      action: ACTIONS.HANDBACK_REASON_CHANGED,
      targetLabel: 'Hand-back reason question',
      oldValue: before.mode,
      newValue: after.mode,
      details: {
        before: { mode: before.mode, skipTechIds: before.skipTechIds, showAdvancedTeam: before.showAdvancedTeam },
        after: { mode: after.mode, skipTechIds: after.skipTechIds, showAdvancedTeam: after.showAdvancedTeam },
      },
    });
    logger.info(`Hand-back reason question for workspace ${ws} set to "${MODE_WORDS[after.mode]}" (${after.skipTechIds.length} can skip, escalate ${after.showAdvancedTeam ? 'on' : 'off'}) by ${actorEmail || 'unknown'}`);
    return after;
  }
}

const handBackReasonSettingsService = new HandBackReasonSettingsService();
export default handBackReasonSettingsService;
