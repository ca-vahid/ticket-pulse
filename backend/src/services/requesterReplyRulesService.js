import settingsRepository from './settingsRepository.js';
import logger from '../utils/logger.js';

/**
 * What Ticket Pulse does by itself when a requester replies (13 Oct 2026),
 * Settings → Ticket Ops → When a requester replies. Per workspace:
 *
 *  - rerouteWhenOwnerAway  the ticket's owner is away for more than a day:
 *                          clear the owner and send the ticket back through
 *                          assignment (ownerAwayRerouteService).
 *  - suggestNewRequest     a reply that reopens a long-resolved ticket and
 *                          reads like new work: suggest splitting it into its
 *                          own ticket (newRequestSuggestionService). Suggest
 *                          only, never automatic.
 *  - nudgeDoneNotTold      (10 Dec 2026) "Work finished but the requester wasn't told": an agent's
 *                          internal note says the work is done, a working day
 *                          has passed and the requester was never told — one
 *                          private note, an alert to the assignee and a drafted
 *                          reply (followUpNudgeService's hourly sweep).
 *  - replyCheckMonthlyCapUsd
 *                          the monthly limit for the model call that reads the
 *                          replies the out-of-office and keyword checks cannot
 *                          (requesterReplyReopenService.readReply), shared
 *                          with the follow-up checks (requester_reply_judgement).
 *
 * Reopening is no longer set here (MEGA 11-14, Part A: one reopen path): Mail
 * Workflows → "Reopen on requester reply" decides. The old keys
 * (reopenOnReply, reopenStatuses, ignoreThanks, retiredWorkflows) were never
 * saved in production (audit 14 Nov 2026) and are ignored on read.
 *
 * Storage: the existing key/value `app_settings` table, one workspace-scoped
 * key holding a small JSON object (the `also_notify_additional_requesters_ws<N>`
 * precedent) — no migration. A workspace that never saved the key gets the
 * defaults below: owner-away and new-request ON for IT (workspace 1), OFF
 * everywhere else. Reads are cached briefly and fall back to OFF when the
 * settings store cannot be read, so a hiccup can never start moving tickets.
 */
const CACHE_TTL_MS = 30 * 1000;
const cache = new Map(); // workspaceId -> { value, at }

/** Workspaces where the owner-away and new-request rules start ON until someone saves a choice. */
export const DEFAULT_ON_WORKSPACE_IDS = Object.freeze([1]);

/** The on/off switches. */
export const RULE_KEYS = Object.freeze(['rerouteWhenOwnerAway', 'suggestNewRequest', 'nudgeDoneNotTold']);

/** The monthly limits the page offers for reading replies (US dollars). */
export const REPLY_CHECK_CAP_CHOICES = Object.freeze([5, 10, 25, 50]);
export const DEFAULT_REPLY_CHECK_CAP_USD = 10;

export function requesterReplyRulesSettingKey(workspaceId) {
  return `requester_reply_rules_ws${Number(workspaceId) || 0}`;
}

export function defaultRules(workspaceId) {
  const on = DEFAULT_ON_WORKSPACE_IDS.includes(Number(workspaceId));
  return {
    rerouteWhenOwnerAway: on,
    suggestNewRequest: on,
    nudgeDoneNotTold: on,
    replyCheckMonthlyCapUsd: DEFAULT_REPLY_CHECK_CAP_USD,
  };
}

function offRules() {
  return { ...defaultRules(0), rerouteWhenOwnerAway: false, suggestNewRequest: false, nudgeDoneNotTold: false };
}

function parseStored(raw, workspaceId) {
  const rules = defaultRules(workspaceId);
  if (raw === null || raw === undefined || raw === '') return rules;
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch { return rules; }
  }
  if (!obj || typeof obj !== 'object') return rules;
  for (const key of RULE_KEYS) {
    if (typeof obj[key] === 'boolean') rules[key] = obj[key];
  }
  if (REPLY_CHECK_CAP_CHOICES.includes(Number(obj.replyCheckMonthlyCapUsd))) rules.replyCheckMonthlyCapUsd = Number(obj.replyCheckMonthlyCapUsd);
  return rules;
}

const copy = (value) => ({ ...value });

export async function getRequesterReplyRules(workspaceId) {
  const id = Number(workspaceId);
  if (!Number.isFinite(id) || id <= 0) return offRules();
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return copy(hit.value);
  let value;
  try {
    value = parseStored(await settingsRepository.get(requesterReplyRulesSettingKey(id)), id);
  } catch (err) {
    logger.warn(`requesterReplyRules: settings read failed for workspace ${id} (treating as off): ${err.message}`);
    return offRules(); // not cached: the next read tries again
  }
  cache.set(id, { value, at: Date.now() });
  return copy(value);
}

/**
 * Save a patch: the switches (booleans) and replyCheckMonthlyCapUsd (one of
 * REPLY_CHECK_CAP_CHOICES). Anything else is ignored (old reopen keys included).
 */
export async function setRequesterReplyRules(workspaceId, patch = {}) {
  const id = Number(workspaceId);
  if (!Number.isFinite(id) || id <= 0) throw new Error('workspaceId is required');
  let current;
  try {
    current = parseStored(await settingsRepository.get(requesterReplyRulesSettingKey(id)), id);
  } catch {
    current = defaultRules(id);
  }
  const next = copy(current);
  for (const key of RULE_KEYS) {
    if (typeof patch?.[key] === 'boolean') next[key] = patch[key];
  }
  if (REPLY_CHECK_CAP_CHOICES.includes(Number(patch?.replyCheckMonthlyCapUsd))) next.replyCheckMonthlyCapUsd = Number(patch.replyCheckMonthlyCapUsd);
  await settingsRepository.set(requesterReplyRulesSettingKey(id), JSON.stringify(next));
  cache.set(id, { value: next, at: Date.now() });
  return copy(next);
}

export function invalidateRequesterReplyRulesCache(workspaceId = null) {
  if (workspaceId === null) cache.clear();
  else cache.delete(Number(workspaceId));
}

export default {
  DEFAULT_ON_WORKSPACE_IDS,
  RULE_KEYS,
  REPLY_CHECK_CAP_CHOICES,
  DEFAULT_REPLY_CHECK_CAP_USD,
  requesterReplyRulesSettingKey,
  defaultRules,
  getRequesterReplyRules,
  setRequesterReplyRules,
  invalidateRequesterReplyRulesCache,
};
