import prisma from './prisma.js';

/**
 * Who may see AI assignment suggestions, and how much of them (QA 09-15 #1,
 * widened QA 12-03 #1, levels QA 12-08 #5).
 *
 * Reviewers and admins always see everything. Everyone else — Standard
 * ('viewer'), Read-only and Basic access (a technician with no access row) —
 * sees what the workspace's level allows (assignment_configs.ai_visibility_level):
 *
 *   0  Hidden       the ticket reads as plainly Unassigned: no suggestion, no
 *                   AI runs, no "awaiting AI approval" count leave the server.
 *   1  Top 3        the top three picks as names in rank order.
 *   2  + reasoning  and the AI's reasoning (per pick, and overall).
 *   3  + full run   and the pipeline stages, run facts, and the read-only run
 *                   view (GET /api/tickets/:id/ai-runs/:runId).
 *
 * Team-safe (QA 12-08 UI note): at every level a non-reviewer gets names in
 * rank order, never a match % or score — numbers beside colleagues' names
 * read like a leaderboard. Scores are taken out here, server-side.
 *
 * No level saved yet: the 4.4.43 switch (ai_suggestions_for_basic) decides —
 * off → 0; on → 1, the closest level to what those members could see before
 * this change (the top pick in the list and preview; the AI tab said "visible
 * to reviewers and admins" and the run page was admin-only). Saving the
 * setting writes both columns, so the old switch stays truthful (level > 0).
 *
 * "View as" needs nothing special: a role view answers getAccessRole with the
 * role being tried on, so the actor here already carries it.
 *
 * Fails closed: no actor, or a config read that fails, hides suggestions from
 * everyone but reviewers and admins.
 */

export const AI_VISIBILITY = Object.freeze({ HIDDEN: 0, TOP3: 1, REASONING: 2, FULL: 3 });
export const AI_VISIBILITY_LEVELS = Object.freeze([0, 1, 2, 3]);
/** The level a workspace with the old switch ON (and no saved level) gets. */
export const LEGACY_ON_LEVEL = AI_VISIBILITY.TOP3;

export function isAiVisibilityLevel(n) {
  return Number.isInteger(n) && n >= 0 && n <= 3;
}

/** The workspace level from an assignment_configs row (null row = column defaults). */
export function levelFromConfig(cfg) {
  if (cfg && isAiVisibilityLevel(cfg.aiVisibilityLevel)) return cfg.aiVisibilityLevel;
  return cfg?.aiSuggestionsForBasic === false ? AI_VISIBILITY.HIDDEN : LEGACY_ON_LEVEL;
}

export function actorAlwaysSeesAiSuggestions(actor) {
  if (!actor) return false;
  if (actor.kind === 'admin' || actor.role === 'admin') return true;
  return actor.workspaceRole === 'admin' || actor.workspaceRole === 'reviewer';
}

// The level per workspace, briefly cached: every list, detail and stats read
// asks. PUT /assignment/config drops the entry on save.
const SETTING_TTL_MS = 45_000;
const settingCache = new Map(); // workspaceId -> { level, expiresAt }

async function workspaceLevel(workspaceId) {
  const key = Number(workspaceId);
  const hit = settingCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.level;
  const cfg = await prisma.assignmentConfig.findUnique({
    where: { workspaceId },
    select: { aiSuggestionsForBasic: true, aiVisibilityLevel: true },
  });
  const level = levelFromConfig(cfg);
  settingCache.set(key, { level, expiresAt: Date.now() + SETTING_TTL_MS });
  return level;
}

/** Forget the cached level (after a config save; tests). No id = all workspaces. */
export function invalidateAiSuggestionSetting(workspaceId) {
  if (workspaceId === undefined || workspaceId === null) settingCache.clear();
  else settingCache.delete(Number(workspaceId));
}

/**
 * What this actor may see of AI assignment in this workspace:
 *   { level: 0..3, full: boolean }  full = reviewer/admin (everything, scores included).
 */
export async function aiVisibilityFor(workspaceId, actor) {
  if (!actor) return { level: AI_VISIBILITY.HIDDEN, full: false };
  if (actorAlwaysSeesAiSuggestions(actor)) return { level: AI_VISIBILITY.FULL, full: true };
  try {
    return { level: await workspaceLevel(workspaceId), full: false };
  } catch {
    return { level: AI_VISIBILITY.HIDDEN, full: false };
  }
}

/** True when this actor must not see AI suggestions at all in this workspace. */
export async function hideAiSuggestionsFor(workspaceId, actor) {
  const view = await aiVisibilityFor(workspaceId, actor);
  return !view.full && view.level === AI_VISIBILITY.HIDDEN;
}

/**
 * The ticket-detail payload without its AI assignment fields: no pipeline runs
 * (each carries the ranked recommendation), no latest run. `aiSuggestionsHidden`
 * tells the page why the AI card and AI runs are missing.
 */
export function withoutAiSuggestions(ticket) {
  if (!ticket) return ticket;
  return { ...ticket, pipelineRuns: [], latestPipelineRun: null, aiSuggestionsHidden: true };
}

/** A stats response body without the "awaiting AI approval" count. Never mutates (the body may be cached). */
export function withoutAwaitingApproval(body) {
  if (!body?.data || typeof body.data !== 'object' || !('awaitingApproval' in body.data)) return body;
  const data = { ...body.data };
  delete data.awaitingApproval;
  return { ...body, data };
}

// ---------------------------------------------------------------- scrubbing

/** The ranked list inside a stored recommendation (array, {recommendations: [...]}, or a JSON string of one). */
export function recommendationArray(recommendation) {
  if (!recommendation) return [];
  if (Array.isArray(recommendation)) return recommendation;
  const inner = recommendation.recommendations;
  if (Array.isArray(inner)) return inner;
  if (typeof inner === 'string' && inner.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(inner);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

const text = (v) => (typeof v === 'string' && v.trim() ? v : null);

/**
 * A recommendation as a non-reviewer may see it at `level`: the top three as
 * names in rank order (never a score), plus reasoning from level 2, plus the
 * run page's descriptive cards (agent briefing, closure notice, ticket type)
 * at level 3.
 */
export function scrubRecommendation(recommendation, level) {
  if (!recommendation || level < AI_VISIBILITY.TOP3) return null;
  const src = Array.isArray(recommendation) ? {} : recommendation;
  const recommendations = recommendationArray(recommendation).slice(0, 3).map((r) => {
    const out = { techId: r?.techId ?? null, techName: r?.techName || r?.name || null };
    if (level >= AI_VISIBILITY.REASONING && text(r?.reasoning)) out.reasoning = r.reasoning;
    return out;
  });
  const out = { recommendations };
  if (level >= AI_VISIBILITY.REASONING && text(src.overallReasoning)) out.overallReasoning = src.overallReasoning;
  if (level >= AI_VISIBILITY.FULL) {
    for (const key of ['agentBriefingHtml', 'closureNoticeHtml', 'ticketClassification', 'ticketType', 'assessedTicketType', 'ticketTypeRationale']) {
      if (text(src[key])) out[key] = src[key];
    }
    if (text(src.escalation?.sentence)) out.escalation = { sentence: src.escalation.sentence };
  }
  return out;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
};

// Always (level 1+): enough for the run's chip, the page's suggestion and the
// History tab line — what happened, never why or how well.
const RUN_BASE_FIELDS = ['id', 'ticketId', 'workspaceId', 'status', 'decision', 'triggerSource', 'createdAt', 'decidedAt', 'assignedTechId', 'syncStatus'];
// Level 2+: the people's own words about the decision.
const RUN_REASONING_FIELDS = ['overrideReason', 'decisionNote', 'reboundFrom'];
// Level 3: run facts and stages (the "full run" a non-reviewer may read).
const RUN_FULL_FIELDS = [
  'errorMessage', 'queuedAt', 'queuedReason', 'claimedAt', 'decidedByEmail',
  'llmProvider', 'llmModel', 'llmFallbackUsed', 'llmFallbackReason', 'llmAttemptCount',
  'totalDurationMs', 'totalTokensUsed', 'syncedAt', 'syncError',
  'priorityWritebackStatus', 'priorityWritebackError', 'priorityWrittenAt',
  'ticketTypeWritebackStatus', 'ticketTypeWritebackError', 'ticketTypeWrittenAt',
];
const STEP_FIELDS = ['id', 'stepNumber', 'stepName', 'status', 'durationMs', 'errorMessage'];

/**
 * One pipeline run as a non-reviewer may see it at `level` (null at 0). Never
 * carries a score, the transcript, step inputs/outputs or LLM prompts — those
 * stay with reviewers and admins at every level.
 */
export function scrubRunForLevel(run, level) {
  if (!run || level < AI_VISIBILITY.TOP3) return null;
  const out = pick(run, RUN_BASE_FIELDS);
  if (run.assignedTech) out.assignedTech = { id: run.assignedTech.id ?? null, name: run.assignedTech.name ?? null };
  out.recommendation = scrubRecommendation(run.recommendation, level);
  if (level >= AI_VISIBILITY.REASONING) {
    Object.assign(out, pick(run, RUN_REASONING_FIELDS));
    if (Array.isArray(run.corrections)) {
      out.corrections = run.corrections.map((c) => ({
        id: c.id,
        reason: c.reason ?? null,
        createdAt: c.createdAt ?? null,
        fromTechnician: c.fromTechnician ? { id: c.fromTechnician.id, name: c.fromTechnician.name } : null,
        toTechnician: c.toTechnician ? { id: c.toTechnician.id, name: c.toTechnician.name } : null,
      }));
    }
  }
  if (level >= AI_VISIBILITY.FULL) {
    Object.assign(out, pick(run, RUN_FULL_FIELDS));
    if (Array.isArray(run.steps)) out.steps = run.steps.map((s) => pick(s, STEP_FIELDS));
  }
  out.visibilityLevel = level;
  return out;
}

/** The ticket-detail payload's AI runs at a non-reviewer's level (0 = withoutAiSuggestions). */
export function ticketWithAiLevel(ticket, level) {
  if (!ticket) return ticket;
  if (level < AI_VISIBILITY.TOP3) return withoutAiSuggestions(ticket);
  const runs = Array.isArray(ticket.pipelineRuns) ? ticket.pipelineRuns.map((r) => scrubRunForLevel(r, level)) : [];
  return {
    ...ticket,
    pipelineRuns: runs,
    latestPipelineRun: ticket.latestPipelineRun ? scrubRunForLevel(ticket.latestPipelineRun, level) : null,
  };
}

/** A queue row's `ai` block without scores (candidates keep their rank order). */
export function withoutAiScores(ai) {
  if (!ai || typeof ai !== 'object') return ai;
  const out = { ...ai };
  if ('score' in out) out.score = null;
  if (Array.isArray(out.candidates)) out.candidates = out.candidates.map((c) => ({ ...c, score: null }));
  return out;
}

export default {
  AI_VISIBILITY, actorAlwaysSeesAiSuggestions, aiVisibilityFor, hideAiSuggestionsFor, withoutAiSuggestions,
  withoutAwaitingApproval, invalidateAiSuggestionSetting, levelFromConfig, scrubRunForLevel,
  scrubRecommendation, ticketWithAiLevel, withoutAiScores,
};
