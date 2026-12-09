import { useEffect, useState } from 'react';
import { searchAPI } from '../../services/api';

/**
 * The workspace's search settings (Settings → Search): which areas are on and
 * the default history scope. One request per workspace per session, shared by
 * every reader. Fails open to the defaults (everything on, Recent) — the
 * server still enforces the switches on every search.
 */
export const DEFAULT_SEARCH_SETTINGS = Object.freeze({
  areas: Object.freeze({
    conversations: true, similar: true, knowledge: true, pages: true, requesters: true, agents: true, tasks: true, departments: true,
  }),
  defaultHistory: 'recent',
});

const cache = new Map(); // workspaceId -> settings
const inflight = new Map();

function normalize(data) {
  const areas = { ...DEFAULT_SEARCH_SETTINGS.areas };
  for (const key of Object.keys(areas)) {
    if (typeof data?.areas?.[key] === 'boolean') areas[key] = data.areas[key];
  }
  return { areas, defaultHistory: data?.defaultHistory === 'all' ? 'all' : 'recent' };
}

function load(wsKey) {
  if (!inflight.has(wsKey)) {
    inflight.set(wsKey, Promise.resolve().then(() => searchAPI.getSettings())
      .then((res) => normalize(res?.data))
      .catch(() => normalize(null))
      .then((value) => { cache.set(wsKey, value); inflight.delete(wsKey); return value; }));
  }
  return inflight.get(wsKey);
}

/** Tests only. */
export function resetSearchSettingsCache() {
  cache.clear();
  inflight.clear();
}

/** After an admin saves Settings → Search: the next reader refetches. */
export function clearSearchSettingsCache() {
  resetSearchSettingsCache();
}

/** @returns {{ areas: Record<string, boolean>, defaultHistory: 'recent'|'all' } | null} null while loading. */
export function useSearchSettings(workspaceId) {
  const wsKey = String(workspaceId ?? '');
  const [, bump] = useState(0);
  useEffect(() => {
    if (cache.has(wsKey)) return undefined;
    let alive = true;
    load(wsKey).then(() => { if (alive) bump((n) => n + 1); });
    return () => { alive = false; };
  }, [wsKey]);
  return cache.get(wsKey) || null;
}
