import prisma from './prisma.js';

/**
 * Who may see AI assignment suggestions (QA 09-15 #1, widened QA 12-03 #1).
 *
 * A workspace can keep suggestions to reviewers and admins
 * (assignment_configs.ai_suggestions_for_basic = false). Then everyone else —
 * Standard ('viewer'), Read-only and Basic access (a technician with no access
 * row) — sees an unassigned ticket as plainly Unassigned: the suggestion, the
 * AI runs, their recommendations and the "awaiting AI approval" count never
 * leave the server.
 *
 * "View as" needs nothing special: a role view answers getAccessRole with the
 * role being tried on, so the actor here already carries it.
 *
 * Fails closed: no actor, or a config read that fails, hides suggestions from
 * everyone but reviewers and admins.
 */
export function actorAlwaysSeesAiSuggestions(actor) {
  if (!actor) return false;
  if (actor.kind === 'admin' || actor.role === 'admin') return true;
  return actor.workspaceRole === 'admin' || actor.workspaceRole === 'reviewer';
}

// ai_suggestions_for_basic per workspace, briefly cached: every list, detail
// and stats read asks. PUT /assignment/config drops the entry on save.
const SETTING_TTL_MS = 45_000;
const settingCache = new Map(); // workspaceId -> { forBasic: boolean, expiresAt }

async function suggestionsForBasic(workspaceId) {
  const key = Number(workspaceId);
  const hit = settingCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.forBasic;
  const cfg = await prisma.assignmentConfig.findUnique({ where: { workspaceId }, select: { aiSuggestionsForBasic: true } });
  // No config row = the column default (true).
  const forBasic = cfg?.aiSuggestionsForBasic !== false;
  settingCache.set(key, { forBasic, expiresAt: Date.now() + SETTING_TTL_MS });
  return forBasic;
}

/** Forget the cached switch (after a config save; tests). No id = all workspaces. */
export function invalidateAiSuggestionSetting(workspaceId) {
  if (workspaceId === undefined || workspaceId === null) settingCache.clear();
  else settingCache.delete(Number(workspaceId));
}

/** True when this actor must not see AI suggestions in this workspace. */
export async function hideAiSuggestionsFor(workspaceId, actor) {
  if (!actor) return true;
  if (actorAlwaysSeesAiSuggestions(actor)) return false;
  try {
    return !(await suggestionsForBasic(workspaceId));
  } catch {
    return true;
  }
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

export default {
  actorAlwaysSeesAiSuggestions, hideAiSuggestionsFor, withoutAiSuggestions, withoutAwaitingApproval, invalidateAiSuggestionSetting,
};
