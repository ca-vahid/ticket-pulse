/**
 * Nightly Entra profile refresh for requesters (Dec 2026).
 *
 * requesterProfileService.refreshRequesterEntraProfile only runs when a
 * profile is viewed (7-day freshness), and the half-hourly sweep
 * (requesterEntraSweepService) only looks up people never looked up. So job
 * titles and departments of everyone else went stale: hundreds of active
 * people on our own domains more than 30 days old.
 *
 * Once a night (02:20 Pacific) this refreshes active requesters on the
 * company's own domains (the sweep's REQUESTER_ENTRA_DOMAINS list) whose
 * profile was never synced or is older than 7 days — never-synced first, then
 * oldest — at most NIGHTLY_LIMIT a night, one at a time, at most ~5 a second.
 * Through refreshRequesterEntraProfile, so every field is written the same way.
 *
 * Skipped: unattended (automation) mailboxes, suppressed rows, inactive rows,
 * and a recorded miss (entraMissingAt) checked in the last MISS_RECHECK_MS —
 * a miss is a miss (QA 09-09), retried only after that.
 *
 * Graph safety: before the run a real profile lookup of a known-good address
 * must succeed (directoryPreflight; a failure stops the run quietly, nothing
 * is written). The profile lookup turns every Graph error (403, 429, 5xx) into
 * "no profile", which the refresh records as a miss; so after
 * MAX_CONSECUTIVE_MISSES misses in a row the run stops if nobody was found
 * tonight, and otherwise repeats the known-good lookup and stops if it fails.
 * MAX_CONSECUTIVE_FAILURES rows in a row that could not be saved also stop it.
 *
 * Off with REQUESTER_ENTRA_NIGHTLY=false (on by default; never under tests).
 * Never throws. One summary line per run.
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { fetchEntraProfile, refreshRequesterEntraProfile } from './requesterProfileService.js';
import { sweepDomains } from './requesterEntraSweepService.js';

// 02:20 every night, America/Vancouver (explicit fields, no stepped ranges).
export const ENTRA_NIGHTLY_CRON = '20 2 * * *';
export const NIGHTLY_LIMIT = 400;
// Sequential, never faster than one lookup per 200 ms (~5 a second).
export const NIGHTLY_PACE_MS = 200;
export const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
export const MISS_RECHECK_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_CONSECUTIVE_MISSES = 25;
export const MAX_CONSECUTIVE_FAILURES = 10;

export function nightlyEnabled(env = process.env) {
  if (env.NODE_ENV === 'test') return false;
  return String(env.REQUESTER_ENTRA_NIGHTLY ?? '').trim().toLowerCase() !== 'false';
}

/** The Prisma `where` for the rows due tonight. */
export function nightlySelectionWhere({ domains = [], now = Date.now() } = {}) {
  const staleBefore = new Date(now - STALE_AFTER_MS);
  const missBefore = new Date(now - MISS_RECHECK_MS);
  return {
    isActive: true,
    unattended: false,
    suppressedAt: null,
    OR: domains.map((d) => ({ email: { endsWith: `@${d}`, mode: 'insensitive' } })),
    AND: [
      { OR: [{ entraProfileSyncedAt: null }, { entraProfileSyncedAt: { lt: staleBefore } }] },
      { OR: [{ entraMissingAt: null }, { entraMissingAt: { lt: missBefore } }] },
    ],
  };
}

const NIGHTLY_SELECT = {
  id: true, email: true, unattended: true, entraProfileSyncedAt: true, entraMissingAt: true,
};

/**
 * Does the directory really answer? A token is not enough: the profile lookup
 * turns a 403, 429 or 5xx into "no profile", which the refresh would record as
 * a miss. So the check looks up a known-good address — the active requester
 * synced most recently — and only a real profile back counts. With no such
 * row yet (a fresh database) a working sign-in is enough. { ok, reason, check }.
 * Never throws.
 */
export async function directoryPreflight({ lookup = fetchEntraProfile } = {}) {
  try {
    const { default: azureAdService } = await import('./azureAdService.js');
    const { default: graphMailClient } = await import('../integrations/graphMailClient.js');
    const azure = azureAdService.isConfigured();
    if (!azure && !graphMailClient.isConfigured()) return { ok: false, reason: 'not_configured' };
    if (azure) await azureAdService.getAccessToken();
    const known = await prisma.requester.findFirst({
      where: {
        isActive: true, unattended: false, entraMissingAt: null, entraProfileSyncedAt: { not: null }, email: { not: null },
      },
      orderBy: { entraProfileSyncedAt: 'desc' },
      select: { email: true },
    });
    if (!known?.email) return { ok: true, check: 'sign_in_only' };
    const profile = await lookup(known.email);
    return profile ? { ok: true, check: 'lookup' } : { ok: false, reason: 'lookup_failed' };
  } catch (err) {
    return { ok: false, reason: 'auth_failed', error: err.message };
  }
}

const defaultSleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });
const stampAfter = (value, since) => {
  const t = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(t) && t >= since;
};

let running = false;

/**
 * One night's run. Everything is injectable for tests. Returns
 * { due, refreshed, missed, failed, stopped? }.
 */
export async function runNightlyEntraRefresh({
  limit = NIGHTLY_LIMIT,
  paceMs = NIGHTLY_PACE_MS,
  now = Date.now(),
  domains = sweepDomains(),
  refresh = refreshRequesterEntraProfile,
  preflight = directoryPreflight,
  sleep = defaultSleep,
  clock = () => Date.now(),
} = {}) {
  const out = {
    due: 0, refreshed: 0, missed: 0, failed: 0,
  };
  if (running) return { ...out, skipped: 'already_running' };
  running = true;
  try {
    if (!Array.isArray(domains) || domains.length === 0) return { ...out, skipped: 'no_domains' };
    const ready = await Promise.resolve().then(preflight).catch((err) => ({ ok: false, reason: 'auth_failed', error: err.message }));
    if (!ready?.ok) {
      logger.info(`Requester Entra nightly refresh: not run (${ready?.reason || 'directory unavailable'})`);
      return { ...out, stopped: ready?.reason || 'directory_unavailable' };
    }
    let rows;
    try {
      rows = await prisma.requester.findMany({
        where: nightlySelectionWhere({ domains, now }),
        select: NIGHTLY_SELECT,
        orderBy: [{ entraProfileSyncedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
        take: Math.max(0, Number(limit) || 0),
      });
    } catch (err) {
      logger.warn(`Requester Entra nightly refresh: the due list could not be read (${err.message})`);
      return { ...out, stopped: 'read_failed' };
    }
    out.due = Array.isArray(rows) ? rows.length : 0;
    let missesInARow = 0;
    let failuresInARow = 0;
    for (let i = 0; i < out.due; i += 1) {
      const row = rows[i];
      const startedAt = clock();
      let result = null;
      try {
        result = await refresh(row);
      } catch {
        result = null;
      }
      if (result && stampAfter(result.entraProfileSyncedAt, startedAt)) {
        out.refreshed += 1;
        missesInARow = 0;
        failuresInARow = 0;
      } else if (result && stampAfter(result.entraMissingAt, startedAt)) {
        out.missed += 1;
        missesInARow += 1;
        failuresInARow = 0;
      } else {
        out.failed += 1;
        failuresInARow += 1;
      }
      if (failuresInARow >= MAX_CONSECUTIVE_FAILURES) {
        out.stopped = 'failures';
        break;
      }
      if (missesInARow >= MAX_CONSECUTIVE_MISSES) {
        // A run of misses may be Graph failing (its lookup reads every error as
        // "no profile"). None found at all tonight: stop, nothing more stamped.
        if (out.refreshed === 0) {
          out.stopped = 'no_successes';
          break;
        }
        // Some were found earlier: check a known-good address really answers.
        const again = await Promise.resolve().then(preflight).catch(() => ({ ok: false, reason: 'auth_failed' }));
        if (!again?.ok) {
          out.stopped = again?.reason || 'auth_failed';
          break;
        }
        missesInARow = 0;
      }
      if (i < out.due - 1 && paceMs > 0) {
        const wait = paceMs - (clock() - startedAt);
        if (wait > 0) await sleep(wait);
      }
    }
    logger.info(`Requester Entra nightly refresh: ${out.refreshed} refreshed, ${out.missed} not in the directory, ${out.failed} failed (of ${out.due} due)`
      + `${out.stopped ? `; stopped early (${out.stopped})` : ''}`);
    return out;
  } catch (err) {
    logger.warn(`Requester Entra nightly refresh failed (non-fatal): ${err.message}`);
    return { ...out, stopped: 'error' };
  } finally {
    running = false;
  }
}

export default {
  ENTRA_NIGHTLY_CRON, nightlyEnabled, nightlySelectionWhere, runNightlyEntraRefresh, directoryPreflight,
};
