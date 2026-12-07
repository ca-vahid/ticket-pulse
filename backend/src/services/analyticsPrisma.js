import { PrismaClient } from '@prisma/client';
import prisma from './prisma.js';
import logger from '../utils/logger.js';

/**
 * Analytics' own database client (Analytics performance work, Dec 2026).
 *
 * Analytics reads are the heaviest queries the app runs. On the shared pool
 * (15 connections per instance) one 12-month page load could hold most of
 * them and every other page queued behind it. This client has its own small
 * pool, so web pages keep theirs:
 *   - connection_limit=3   at most three analytics queries on the wire
 *   - pool_timeout=30      wait for a slot up to the statement budget
 *   - statement_timeout    30 s per statement, so a runaway read ends itself
 *   - work_mem 32MB        sorts/hashes of a range read stay in memory
 *   - application_name     visible apart in pg_stat_activity
 * The two settings go through the libpq `options` startup parameter, which
 * Prisma's Postgres connector passes to the server at connection start.
 * PgBouncer (port 6432 or pgbouncer=true) rejects that startup parameter,
 * and Prisma connects lazily so there is no fallback once it fails — behind
 * PgBouncer the options are left out (with a warning) and only the pool cap
 * applies.
 *
 * Note: Prisma cannot cancel a query already sent. A computation abandoned
 * because its request went away stops at its next stage, but the query it
 * was waiting on keeps one of these three connections until it finishes (or
 * hits statement_timeout).
 *
 * ANALYTICS_DATABASE_URL, when set, is used as the base instead of
 * DATABASE_URL and its own parameters win (we only fill in what it lacks).
 * ANALYTICS_DB_POOL=off falls back to the main client (kill switch).
 * Under tests the main client is re-exported, so suites that mock
 * services/prisma.js keep working unchanged.
 */

export const ANALYTICS_POOL_DEFAULTS = Object.freeze({
  connectionLimit: 3,
  poolTimeoutSeconds: 30,
  statementTimeoutMs: 30000,
  workMem: '32MB',
  applicationName: 'ticket-pulse-analytics',
});

function encodeQuery(params) {
  // encodeURIComponent, not URLSearchParams: spaces must travel as %20 and
  // '=' as %3D inside the options value.
  return [...params.entries()]
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

function mergeOptions(existing, settings) {
  let out = String(existing || '').trim();
  for (const [name, value] of settings) {
    const pattern = new RegExp(`(^|\\s)(-c\\s*|--)${name}=`);
    if (!pattern.test(out)) out = `${out} -c ${name}=${value}`.trim();
  }
  return out;
}

function parseUrl(baseUrl) {
  if (!baseUrl) return null;
  try {
    const url = new URL(String(baseUrl).trim());
    return /^postgres(ql)?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/** True when the URL goes through PgBouncer (port 6432 or pgbouncer=true). */
export function usesPgBouncer(baseUrl) {
  const url = parseUrl(baseUrl);
  if (!url) return false;
  return url.port === '6432' || String(url.searchParams.get('pgbouncer') || '').toLowerCase() === 'true';
}

/**
 * Build the analytics connection URL from a base Postgres URL.
 * `override: true` (the DATABASE_URL case) replaces connection_limit with the
 * analytics cap; `override: false` (an explicit ANALYTICS_DATABASE_URL) only
 * adds what is missing. Behind PgBouncer no `options` are added. Returns null
 * for an unparseable base.
 */
export function buildAnalyticsDatabaseUrl(baseUrl, {
  override = true,
  connectionLimit = ANALYTICS_POOL_DEFAULTS.connectionLimit,
  poolTimeoutSeconds = ANALYTICS_POOL_DEFAULTS.poolTimeoutSeconds,
  statementTimeoutMs = ANALYTICS_POOL_DEFAULTS.statementTimeoutMs,
  workMem = ANALYTICS_POOL_DEFAULTS.workMem,
  applicationName = ANALYTICS_POOL_DEFAULTS.applicationName,
} = {}) {
  const url = parseUrl(baseUrl);
  if (!url) return null;
  const params = new URLSearchParams(url.search);
  const put = (key, value, force) => {
    if (force || !params.has(key)) params.set(key, String(value));
  };
  put('connection_limit', connectionLimit, override);
  put('pool_timeout', poolTimeoutSeconds, false);
  put('application_name', applicationName, override);
  if (!usesPgBouncer(baseUrl)) {
    params.set('options', mergeOptions(params.get('options'), [
      ['statement_timeout', statementTimeoutMs],
      ['work_mem', workMem],
    ]));
  }
  url.search = `?${encodeQuery(params)}`;
  return url.toString();
}

// ---- Postgres unit parsing, to compare what the server reports with what
// the URL asked for (pg_settings: statement_timeout in ms, work_mem in kB).
const DURATION_MS = { us: 0.001, ms: 1, s: 1000, min: 60_000, h: 3_600_000, d: 86_400_000 };
const MEMORY_KB = { B: 1 / 1024, kB: 1, MB: 1024, GB: 1024 ** 2, TB: 1024 ** 3 };

export function pgDurationMs(value) {
  const m = String(value ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*(us|ms|s|min|h|d)?$/);
  return m ? Number(m[1]) * DURATION_MS[m[2] || 'ms'] : null;
}

export function pgMemoryKb(value) {
  const m = String(value ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*(B|kB|MB|GB|TB)?$/);
  return m ? Number(m[1]) * MEMORY_KB[m[2] || 'kB'] : null;
}

/** The statement_timeout / work_mem a URL's `options` asks for, or null. */
export function expectedSessionSettings(url) {
  const parsed = parseUrl(url);
  const options = parsed?.searchParams.get('options');
  if (!options) return null;
  const pick = (name) => options.match(new RegExp(`(?:^|\\s)(?:-c\\s*|--)${name}=(\\S+)`))?.[1] ?? null;
  const statementTimeout = pick('statement_timeout');
  const workMem = pick('work_mem');
  if (statementTimeout === null && workMem === null) return null;
  return {
    statementTimeoutMs: statementTimeout === null ? null : pgDurationMs(statementTimeout),
    workMemKb: workMem === null ? null : pgMemoryKb(workMem),
  };
}

function createAnalyticsClient(env = process.env) {
  if (env.NODE_ENV === 'test') return { client: prisma, dedicated: false, url: null };
  if (String(env.ANALYTICS_DB_POOL || '').toLowerCase() === 'off') return { client: prisma, dedicated: false, url: null };
  const explicit = env.ANALYTICS_DATABASE_URL;
  const base = explicit || env.DATABASE_URL;
  const url = buildAnalyticsDatabaseUrl(base, { override: !explicit });
  if (!url) {
    logger.warn('Analytics database pool: no usable connection URL — using the main client');
    return { client: prisma, dedicated: false, url: null };
  }
  if (usesPgBouncer(base)) {
    logger.warn('Analytics database pool goes through PgBouncer: statement_timeout/work_mem options left out (PgBouncer rejects them); only the 3-connection cap applies');
  }
  try {
    return { client: new PrismaClient({ datasources: { db: { url } } }), dedicated: true, url };
  } catch (error) {
    logger.warn(`Analytics database pool unavailable (${error.message}) — using the main client`);
    return { client: prisma, dedicated: false, url: null };
  }
}

const { client: analyticsPrisma, dedicated, url: analyticsUrl } = createAnalyticsClient();

export const isDedicatedAnalyticsClient = dedicated;

/**
 * Compare the server's effective settings with what the URL asked for.
 * Returns { ok, line } (exported for tests).
 */
export function describeSessionCheck(expected, rows = []) {
  const byName = Object.fromEntries((rows || []).map((r) => [r.name, r]));
  const actualTimeout = byName.statement_timeout ? pgDurationMs(`${byName.statement_timeout.setting}${byName.statement_timeout.unit || ''}`) : null;
  const actualWorkMem = byName.work_mem ? pgMemoryKb(`${byName.work_mem.setting}${byName.work_mem.unit || ''}`) : null;
  const ok = (expected.statementTimeoutMs === null || actualTimeout === expected.statementTimeoutMs)
    && (expected.workMemKb === null || actualWorkMem === expected.workMemKb);
  const line = `Analytics pool session: statement_timeout=${actualTimeout}ms (asked ${expected.statementTimeoutMs ?? '-'}ms) work_mem=${actualWorkMem}kB (asked ${expected.workMemKb ?? '-'}kB)`;
  return { ok, line };
}

let sessionChecked = false;
/**
 * Once per process, confirm the pool's session settings actually reached
 * Postgres (a logged warning, never an error: analytics still works without
 * them, just without the guard rails).
 */
export function checkAnalyticsSessionOnce() {
  if (sessionChecked || !dedicated) return;
  sessionChecked = true;
  const expected = expectedSessionSettings(analyticsUrl);
  if (!expected) return; // PgBouncer or explicit URL without options: nothing to verify
  Promise.resolve()
    .then(() => analyticsPrisma.$queryRawUnsafe(
      "SELECT name, setting, unit FROM pg_settings WHERE name IN ('statement_timeout', 'work_mem')",
    ))
    .then((rows) => {
      const { ok, line } = describeSessionCheck(expected, rows);
      if (ok) logger.info(line);
      else logger.warn(`${line} — the options startup parameter was not applied`);
    })
    .catch((error) => logger.warn(`Analytics pool session check failed: ${error.message}`));
}

export default analyticsPrisma;
