import settingsRepository from './settingsRepository.js';
import logger from '../utils/logger.js';

/**
 * Search settings per workspace: which result areas the header search and the
 * results page offer, and whether tickets default to recent work or all
 * history. Tickets themselves cannot be switched off. Stored as JSON under
 * `search_settings_ws<N>`; a read that fails counts as the defaults, so a
 * settings problem never breaks search.
 */
export const SEARCH_AREAS = Object.freeze(['conversations', 'similar', 'knowledge', 'pages', 'requesters', 'agents', 'tasks', 'departments']);
export const HISTORY_CHOICES = Object.freeze(['recent', 'all']);
const CACHE_TTL_MS = 60 * 1000;
const cache = new Map();

export const settingKey = (workspaceId) => `search_settings_ws${Number(workspaceId) || 0}`;

export function defaultSettings() {
  return { areas: Object.fromEntries(SEARCH_AREAS.map((a) => [a, true])), defaultHistory: 'recent' };
}

/** Raw stored value (JSON string or object) -> full settings; anything odd -> defaults. */
export function parseSettings(raw) {
  const out = defaultSettings();
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch { return out; }
  }
  if (!obj || typeof obj !== 'object') return out;
  if (obj.areas && typeof obj.areas === 'object') {
    for (const area of SEARCH_AREAS) {
      if (typeof obj.areas[area] === 'boolean') out.areas[area] = obj.areas[area];
    }
  }
  if (HISTORY_CHOICES.includes(obj.defaultHistory)) out.defaultHistory = obj.defaultHistory;
  return out;
}

export async function getSearchSettings(workspaceId) {
  const key = settingKey(workspaceId);
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return copyOf(hit.value);
  let value;
  try {
    value = parseSettings(await settingsRepository.get(key));
  } catch (err) {
    logger.warn(`Search settings read failed for workspace ${workspaceId}: ${err.message}`);
    return defaultSettings();
  }
  cache.set(key, { value, until: Date.now() + CACHE_TTL_MS });
  return copyOf(value);
}

const copyOf = (s) => ({ ...s, areas: { ...s.areas } });

export async function setSearchSettings(workspaceId, body = {}, actorEmail = null) {
  // Merge onto what is saved: unknown keys (tickets, anything else) are dropped,
  // booleans coerced.
  // Strict read: a failed read must fail the save, never reset areas to defaults.
  const current = parseSettings(await settingsRepository.get(settingKey(workspaceId)));
  const next = parseSettings({
    areas: { ...current.areas, ...(body?.areas && typeof body.areas === 'object' ? body.areas : {}) },
    defaultHistory: body?.defaultHistory ?? current.defaultHistory,
  });
  await settingsRepository.set(settingKey(workspaceId), JSON.stringify({ ...next, changedBy: actorEmail || null, changedAt: new Date().toISOString() }));
  cache.delete(settingKey(workspaceId));
  return next;
}

export function _resetSearchSettingsCache() { cache.clear(); }

export default { SEARCH_AREAS, getSearchSettings, setSearchSettings };
