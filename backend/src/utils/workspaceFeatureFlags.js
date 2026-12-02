// Workspace feature flags for the category system.
//
// Historically ONE env var — SKILL_HIERARCHY_WORKSPACE_IDS — gated two
// unrelated things at once:
//   1. whether a workspace uses the internal canonical (2-level) category
//      taxonomy for analytics/classification/competency semantics, and
//   2. whether Ticket Pulse mirrors that taxonomy into FreshService (custom
//      objects, lf_ticket_pulse_* custom-field write-back, drift/sync tools).
//
// The Project Accounting rollout (Phase PA, Aug 2026) needs a workspace that
// is canonical WITHOUT any FreshService taxonomy coupling, so the flag is now
// split into two independent sets:
//
//   CANONICAL_CATEGORY_WORKSPACE_IDS  → isCanonicalCategoryWorkspace()
//     "This workspace's category source of truth is the internal
//      competency_categories tree (internalCategoryId/internalSubcategoryId)."
//     Consumed by: ticketCategoryNormalizer (analytics canonical mode),
//     ticketReclassificationService, competencyTools / competencyRepository /
//     competencyAnalysisService / competencyPromptRepository (canonical
//     evidence + hierarchy semantics), assignmentDailyReview* (locked-tree
//     governance rules).
//
//   FS_TAXONOMY_SYNC_WORKSPACE_IDS    → isFsTaxonomySyncWorkspace()
//     "This workspace ALSO mirrors the taxonomy to FreshService."
//     Consumed by: freshServiceActionService (category custom-field
//     write-back), skillHierarchyService (FS objects drift/sync + legacy
//     draft editor), assignment.routes GET /config skillHierarchyEnabled
//     (frontend FS-tools toolbar), priorityBackfillService (legacy rollout
//     scope, kept narrow deliberately).
//
// BACKWARD COMPATIBILITY: while the new env vars are unset, BOTH sets fall
// back to the legacy SKILL_HIERARCHY_WORKSPACE_IDS value (default '1'), so a
// deploy with no env change is behavior-identical to the old single flag.
// Sets are resolved lazily and cached per raw env value so tests (and ops
// tooling) can flip process.env without a module reload.

const LEGACY_ENV = 'SKILL_HIERARCHY_WORKSPACE_IDS';
const LEGACY_DEFAULT = '1';

const cache = new Map();

function resolveSet(primaryEnv) {
  const raw = process.env[primaryEnv] ?? process.env[LEGACY_ENV] ?? LEGACY_DEFAULT;
  const key = `${primaryEnv}|${raw}`;
  let set = cache.get(key);
  if (!set) {
    set = new Set(
      String(raw)
        .split(',')
        .map((value) => Number(value.trim()))
        .filter(Number.isInteger),
    );
    cache.set(key, set);
  }
  return set;
}

// QA 12-01 #1 — the per-workspace switch (app_settings `category_system_ws<id>`,
// { mode: 'modern' | 'legacy', changedBy, changedAt }). The rows are loaded
// into this map by services/categorySystemSettingService.js (at boot, every
// 5 minutes, and at once on a write), so the helpers below stay synchronous.
// 'modern' turns a workspace ON for the canonical + category-analytics gates;
// 'legacy' never turns an env-listed workspace off (env stays authoritative).
// The FreshService taxonomy write-back (FS_TAXONOMY_SYNC) never reads it.
const settingModes = new Map(); // workspaceId -> 'modern' | 'legacy'

export const CATEGORY_SYSTEM_MODES = Object.freeze(['modern', 'legacy']);

/** Replace every stored mode (a full reload). `entries`: Map or [[id, mode]]. */
export function setCategorySystemModes(entries) {
  settingModes.clear();
  for (const [id, mode] of (entries instanceof Map ? entries.entries() : (entries || []))) {
    setCategorySystemMode(id, mode);
  }
}

/** One workspace's stored mode (a write); anything but modern/legacy forgets it. */
export function setCategorySystemMode(workspaceId, mode) {
  const id = Number(workspaceId);
  if (!Number.isInteger(id) || id <= 0) return;
  if (CATEGORY_SYSTEM_MODES.includes(mode)) settingModes.set(id, mode);
  else settingModes.delete(id);
}

/** The stored mode for a workspace, or null when it has no setting. */
export function categorySystemSettingMode(workspaceId) {
  return settingModes.get(Number(workspaceId)) || null;
}

/** Env-listed canonical workspace (the setting cannot change it). */
export function isEnvCanonicalCategoryWorkspace(workspaceId) {
  return resolveSet('CANONICAL_CATEGORY_WORKSPACE_IDS').has(Number(workspaceId));
}

function envAnalyticsSet() {
  const raw = process.env.CATEGORY_ANALYTICS_WORKSPACE_IDS ?? '';
  const key = `CATEGORY_ANALYTICS_WORKSPACE_IDS|${raw}`;
  let set = cache.get(key);
  if (!set) {
    set = new Set(String(raw).split(',').map((value) => Number(value.trim())).filter((value) => Number.isInteger(value) && value > 0));
    cache.set(key, set);
  }
  return set;
}

/**
 * What the Settings switch shows for one workspace:
 *   { mode: 'modern'|'legacy', source: 'env'|'setting'|'default' }
 * source 'env' = CANONICAL_CATEGORY_WORKSPACE_IDS names the workspace: it is
 * modern and locked. A workspace only on CATEGORY_ANALYTICS_WORKSPACE_IDS is
 * not locked (review, QA 12-01): it reports its setting / default and can be
 * switched (modern then makes it canonical too). Otherwise the stored
 * setting, else 'legacy' by default (existing workspaces are not backfilled).
 */
export function categorySystemStatus(workspaceId) {
  const id = Number(workspaceId);
  if (isEnvCanonicalCategoryWorkspace(id)) return { mode: 'modern', source: 'env' };
  const stored = categorySystemSettingMode(id);
  if (stored) return { mode: stored, source: 'setting' };
  return { mode: 'legacy', source: 'default' };
}

/**
 * Canonical-category workspace: analytics + classification + competency
 * machinery treat the internal 2-level taxonomy as the source of truth.
 * Env list OR the workspace's category-system setting is 'modern'.
 */
export function isCanonicalCategoryWorkspace(workspaceId) {
  return isEnvCanonicalCategoryWorkspace(workspaceId) || categorySystemSettingMode(workspaceId) === 'modern';
}

/**
 * FS-taxonomy-sync workspace: the canonical taxonomy is additionally mirrored
 * to FreshService (custom objects + lf_ticket_pulse_* field write-back and the
 * drift/sync toolbar). A workspace can be canonical without being FS-synced
 * (Project Accounting is the first such workspace).
 */
export function isFsTaxonomySyncWorkspace(workspaceId) {
  return resolveSet('FS_TAXONOMY_SYNC_WORKSPACE_IDS').has(Number(workspaceId));
}

/**
 * Category-analytics workspace (QA 10-23 #3): analytics and dashboards read
 * the internal category tree (internalCategoryId/internalSubcategoryId), not
 * the FreshService category string. Every canonical workspace, plus the ones
 * in CATEGORY_ANALYTICS_WORKSPACE_IDS: workspaces whose tickets carry Ticket
 * Pulse categories while their competency and assignment rules are still on
 * the flat set (Health & Safety's tree has almost no subcategories, and the
 * canonical competency rules work on subcategories). Unset → no extras.
 */
export function isCategoryAnalyticsWorkspace(workspaceId) {
  // Canonical covers the category-system setting too ('modern' → both gates).
  if (isCanonicalCategoryWorkspace(workspaceId)) return true;
  return envAnalyticsSet().has(Number(workspaceId));
}

/**
 * @deprecated Overloaded pre-split gate — kept only for external callers
 * (ops scripts / older tests). Aliases the FS-taxonomy-sync set, which is the
 * stricter of the two and identical to the historical behavior while the new
 * env vars are unset. In-repo services must use one of the named helpers.
 */
export function isSkillHierarchyWorkspace(workspaceId) {
  return isFsTaxonomySyncWorkspace(workspaceId);
}
