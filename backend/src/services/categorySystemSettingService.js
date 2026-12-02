/**
 * QA 12-01 #1 — the category system, per workspace.
 *
 * Stored as app_settings `category_system_ws<id>` = JSON
 * { mode: 'modern' | 'legacy', changedBy, changedAt }. The synchronous gates
 * in utils/workspaceFeatureFlags.js (isCanonicalCategoryWorkspace,
 * isCategoryAnalyticsWorkspace) read an in-memory map that this service
 * fills: once when the module is first imported (the routes that read and
 * write it load at boot), again every 5 minutes, and at once after a write
 * in this process. The env lists stay authoritative: 'legacy' never turns an
 * env-listed workspace off. FreshService taxonomy write-back
 * (FS_TAXONOMY_SYNC) is never touched by this setting.
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';
// A namespace import: route tests mock the flags module with a subset of its
// exports, and a missing named import would fail the whole module graph.
import * as flags from '../utils/workspaceFeatureFlags.js';

const MODES = ['modern', 'legacy'];
const CATEGORY_SYSTEM_MODES = MODES;
const setCategorySystemModes = (entries) => flags.setCategorySystemModes?.(entries);
const setCategorySystemMode = (id, mode) => flags.setCategorySystemMode?.(id, mode);
const categorySystemStatus = (id) => (typeof flags.categorySystemStatus === 'function'
  ? flags.categorySystemStatus(id)
  : { mode: flags.isCanonicalCategoryWorkspace?.(id) ? 'modern' : 'legacy', source: 'default' });

export const CATEGORY_SYSTEM_KEY_PREFIX = 'category_system_ws';
export const CATEGORY_SYSTEM_REFRESH_MS = 5 * 60 * 1000;

export const categorySystemKey = (workspaceId) => `${CATEGORY_SYSTEM_KEY_PREFIX}${Number(workspaceId) || 0}`;

/** Parse one stored value; null when it is not a usable record. */
export function parseCategorySystemValue(raw) {
  if (!raw) return null;
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!obj || typeof obj !== 'object' || !CATEGORY_SYSTEM_MODES.includes(obj.mode)) return null;
    return { mode: obj.mode, changedBy: obj.changedBy ?? null, changedAt: obj.changedAt ?? null };
  } catch {
    return null;
  }
}

/**
 * Reload every `category_system_ws<id>` row into the map. A failed read keeps
 * what the map already holds (never flips workspaces back to legacy on a
 * blip). Returns the number of workspaces with a stored mode, or null on
 * failure.
 */
export async function refreshCategorySystemSettings() {
  // Review (QA 12-01): a write in this process that lands while this read is
  // in flight must not be overwritten by the older value the read returns.
  const seqAtStart = writeSeq;
  const rows = await Promise.resolve()
    .then(() => prisma.appSettings.findMany({
      where: { key: { startsWith: CATEGORY_SYSTEM_KEY_PREFIX } },
      select: { key: true, value: true },
    }))
    .catch((err) => {
      logger.warn(`Category system settings unreadable, keeping the cached ones (non-fatal): ${err.message}`);
      return null;
    });
  if (!Array.isArray(rows)) return null;
  const entries = [];
  for (const row of rows) {
    const id = Number(String(row.key).slice(CATEGORY_SYSTEM_KEY_PREFIX.length));
    const parsed = parseCategorySystemValue(row.value);
    if (Number.isInteger(id) && id > 0 && parsed) entries.push([id, parsed.mode]);
  }
  const modes = new Map(entries);
  for (const [id, w] of recentWrites) {
    if (w.seq > seqAtStart) modes.set(id, w.mode);
  }
  setCategorySystemModes(modes);
  return entries.length;
}

// Write counter + the latest write per workspace in this process (see refresh).
let writeSeq = 0;
const recentWrites = new Map(); // workspaceId -> { mode, seq }

let timer = null;
let primed = null;

/** Load now (once per process) and keep it fresh every 5 minutes. */
export function primeCategorySystemSettings() {
  if (!primed) {
    primed = refreshCategorySystemSettings();
    if (!timer) {
      timer = setInterval(() => { refreshCategorySystemSettings().catch(() => {}); }, CATEGORY_SYSTEM_REFRESH_MS);
      timer.unref?.();
    }
  }
  return primed;
}

/** Test hook: stop the timer and forget the prime. */
export function _resetCategorySystemSettings() {
  if (timer) clearInterval(timer);
  timer = null;
  primed = null;
  recentWrites.clear();
  setCategorySystemModes([]);
}

/** The stored record (mode + who/when) for one workspace, or null. */
export async function readCategorySystemRecord(workspaceId) {
  const row = await Promise.resolve()
    .then(() => prisma.appSettings.findUnique({ where: { key: categorySystemKey(workspaceId) }, select: { value: true } }))
    .catch(() => null);
  return parseCategorySystemValue(row?.value);
}

/**
 * Store a workspace's mode and update the map at once. Throws on a bad mode
 * or a failed write (the caller reports it).
 */
export async function writeCategorySystemMode(workspaceId, mode, { changedBy = null, now = new Date() } = {}) {
  if (!CATEGORY_SYSTEM_MODES.includes(mode)) throw new Error(`Category system mode must be one of ${CATEGORY_SYSTEM_MODES.join(', ')}`);
  const id = Number(workspaceId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('Invalid workspace id');
  const record = { mode, changedBy: changedBy ? String(changedBy) : null, changedAt: new Date(now).toISOString() };
  const key = categorySystemKey(id);
  await prisma.appSettings.upsert({
    where: { key },
    update: { value: JSON.stringify(record) },
    create: { key, value: JSON.stringify(record), description: 'Category system for this workspace: modern (Ticket Pulse category tree) or legacy (QA 12-01).' },
  });
  writeSeq += 1;
  recentWrites.set(id, { mode, seq: writeSeq });
  setCategorySystemMode(id, mode);
  return record;
}

/**
 * A workspace created from today on starts on the modern category system
 * (QA 12-01 #1; existing workspaces are not backfilled). Non-fatal: a failed
 * write leaves the workspace on legacy and is logged, never failing creation.
 */
export async function defaultNewWorkspaceToModern(workspaceId, changedBy = null) {
  try {
    return await writeCategorySystemMode(workspaceId, 'modern', { changedBy });
  } catch (err) {
    logger.warn(`New workspace ${workspaceId}: could not store the modern category system (non-fatal): ${err.message}`);
    return null;
  }
}

/** The status the API reports: { mode, source } (see categorySystemStatus). */
export function getCategorySystem(workspaceId) {
  return categorySystemStatus(workspaceId);
}

// Load at boot: the routes that read and write this import it at startup.
if (process.env.NODE_ENV !== 'test') primeCategorySystemSettings().catch(() => {});

export default {
  refreshCategorySystemSettings,
  primeCategorySystemSettings,
  readCategorySystemRecord,
  writeCategorySystemMode,
  defaultNewWorkspaceToModern,
  getCategorySystem,
  categorySystemKey,
  parseCategorySystemValue,
};
