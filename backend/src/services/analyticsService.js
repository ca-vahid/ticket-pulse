import { formatInTimeZone } from 'date-fns-tz';
// Analytics reads go through their own small pool (services/analyticsPrisma.js)
// so a heavy page never starves the web pages' connections.
import prisma, { checkAnalyticsSessionOnce } from './analyticsPrisma.js';
import mainPrisma from './prisma.js';
import { createLimiter } from '../utils/concurrencyLimiter.js';
import { abortPromise, throwIfAborted } from '../utils/requestAbort.js';
import { localDateParts } from '../utils/tzDateParts.js';
import { agentCloseRatePct, isAutoHelpResolved } from '../utils/autoHelpMetrics.js';
import competencyRepository from './competencyRepository.js';
import statusService from './statusService.js';
import { getTodayRange } from '../utils/timezone.js';
import { ticketSourceLabel, ticketDisplayRef } from '../utils/ticketOrigin.js';
import { getCategoryMode, normalizeTicketCategory } from '../utils/ticketCategoryNormalizer.js';
import { computePickAccuracy, fetchPickInputs, pickAccuracyExportRows } from './aiPickAccuracy.js';
import { assignerKind } from '../utils/assignerKind.js';
import { isGroupedCopy, shareOf } from '../utils/groupedCopy.js';
import { departmentOf, cityOf, UNKNOWN_DEPARTMENT } from '../utils/requesterDepartment.js';
import { getDepartmentMap } from './departmentMapService.js';

const DEFAULT_TIMEZONE = 'America/Vancouver';
// Canonical fallbacks. Since Phase 8b every per-workspace site resolves the
// registry through the helpers below so custom statuses count under their
// base; 'Waiting on Customer' is a legacy FS label that predates the registry
// and stays in the open scope for FS-born rows.
const OPEN_STATUSES = ['Open', 'Pending', 'Waiting on Customer'];
const LEGACY_OPEN_EXTRAS = ['Waiting on Customer'];

/** Per-workspace open-scope names (Open+Pending bases + legacy FS labels). */
async function openStatusesFor(workspaceId) {
  const names = await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']);
  return [...new Set([...names, ...LEGACY_OPEN_EXTRAS])];
}

/** Per-workspace terminal-scope names (Resolved+Closed bases). */
async function closedStatusesFor(workspaceId) {
  return statusService.statusNamesForBase(workspaceId, ['Resolved', 'Closed']);
}
const RANGE_DAYS = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};
// Endpoint results: fresh for 60s, then served STALE (up to 10 min) while ONE
// background recompute per key replaces them — so revisits and range flips
// paint instantly instead of re-waiting out the full computation (QA: 90d
// loads timed out). Long ranges (12 months, long custom ranges) start that
// background recompute at most once per 10 minutes. Shared ticket fetches
// (the expensive inputs several endpoints have in common) use a short hard
// TTL — just long enough for one endpoint's stages to share a single read.
const CACHE_TTL_MS = 60_000;
const CACHE_STALE_MAX_MS = 10 * 60_000;
const LONG_RANGE_STALE_RECOMPUTE_MS = 10 * 60_000;
// Long-range results stay servable (stale) for 20 minutes, so "recompute at
// most every 10 minutes" really serves stale in between instead of letting
// the entry expire into a cold foreground compute.
const LONG_RANGE_STALE_MAX_MS = 20 * 60_000;
const LONG_RANGE_DAYS = 120;
const SHARED_FETCH_TTL_MS = 45_000;
const MAX_CACHE_ENTRIES = 100;
const cache = new Map();
const pendingCache = new Map();
const lastStaleRecomputeAt = new Map();
// At most two heavy Analytics computations per instance at a time:
// the rest wait their turn (or leave the queue when their request is gone).
const ANALYTICS_MAX_CONCURRENT = 2;
export const analyticsLimiter = createLimiter(ANALYTICS_MAX_CONCURRENT);
import { registerGauge } from './memoryDiagnostics.js';
registerGauge('analytics.cache', () => cache.size);
registerGauge('analytics.pending', () => pendingCache.size);
registerGauge('analytics.running', () => analyticsLimiter.active);
registerGauge('analytics.queued', () => analyticsLimiter.waiting);

// Same leak shape the dashboard read cache had: stale entries were only
// skipped on read, never deleted, and analytics payloads embed ticket lists.
// Sweep on an interval and cap the map so old range/dimension combinations
// can't accumulate forever.
function sweepAnalyticsCache() {
  const now = Date.now();
  for (const [key, entry] of cache) {
    if (now - entry.createdAt >= (entry.retainMs ?? CACHE_TTL_MS)) cache.delete(key);
  }
  for (const [key, at] of lastStaleRecomputeAt) {
    if (now - at >= LONG_RANGE_STALE_RECOMPUTE_MS) lastStaleRecomputeAt.delete(key);
  }
}
setInterval(sweepAnalyticsCache, 30_000).unref();

function enforceAnalyticsCap() {
  if (cache.size <= MAX_CACHE_ENTRIES) return;
  sweepAnalyticsCache();
  while (cache.size > MAX_CACHE_ENTRIES) {
    cache.delete(cache.keys().next().value);
  }
}

const PRIORITY_LABELS = {
  1: 'Low',
  2: 'Medium',
  3: 'High',
  4: 'Urgent',
};

const CATEGORY_TICKET_SELECT = {
  id: true,
  freshserviceTicketId: true,
  nativeNumber: true,
  subject: true,
  status: true,
  priority: true,
  source: true,
  createdAt: true,
  firstAssignedAt: true,
  firstPublicAgentReplyAt: true,
  origin: true,
  tagLinks: { select: { tag: { select: { id: true, name: true, color: true } } } },
  dueBy: true,
  frDueBy: true,
  assignedBy: true,
  assignedTechId: true,
  isSelfPicked: true,
  // Logged vs self-picked (utils/assignerKind.js).
  createdByTechId: true,
  // QA 08-25 #2: assignmentSource() splits actor-less assignments into
  // "assigned at creation / workflow" (activities were synced cleanly and
  // simply contain no assign event) vs "source unavailable" (never synced /
  // sync errored). Both columns are tiny (timestamp + usually-null text).
  activitiesSyncedAt: true,
  activitiesSyncError: true,
  ticketCategory: true,
  tpSkill: true,
  tpSubskill: true,
  internalCategoryId: true,
  internalCategory: { select: { id: true, name: true } },
  internalSubcategoryId: true,
  internalSubcategory: { select: { id: true, name: true, parentId: true, parent: { select: { name: true } } } },
  internalCategoryFit: true,
  internalSubcategoryFit: true,
  taxonomyReviewNeeded: true,
  resolutionTimeSeconds: true,
  // Auto-help P1: 'auto_help' resolutions are not an agent's close
  // (utils/autoHelpMetrics.js) — Team Balance per-agent rows leave them out.
  resolvedByKind: true,
  csatScore: true,
  csatTotalScore: true,
  csatSubmittedAt: true,
  isNoise: true,
  rejectionCount: true,
  requester: { select: { name: true, email: true } },
  // photoUrl is a ~11KB base64 data URL — selecting it per ticket row made a
  // 90-day fetch hydrate 50–150MB per call (× 5 concurrent calls per page
  // load = the analytics timeouts). Anything needing avatars resolves them
  // from a per-technician map instead.
  assignedTech: { select: { id: true, name: true } },
};

function dateKeyToUtcNoon(dateKey) {
  return new Date(`${dateKey}T12:00:00Z`);
}

function inclusiveCalendarDays(startDateKey, endDateKey) {
  const startNoon = dateKeyToUtcNoon(startDateKey);
  const endNoon = dateKeyToUtcNoon(endDateKey);
  return Math.max(1, Math.round((endNoon - startNoon) / 864e5) + 1);
}

function businessDays(startDateKey, endDateKey) {
  let count = 0;
  const cursor = dateKeyToUtcNoon(startDateKey);
  const end = dateKeyToUtcNoon(endDateKey);
  while (cursor <= end) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) count += 1;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return Math.max(1, count);
}

function isBusinessDateKey(dateKey) {
  const day = dateKeyToUtcNoon(dateKey).getUTCDay();
  return day !== 0 && day !== 6;
}

export function parseAnalyticsRange(query = {}, reference = new Date()) {
  const timezone = query.timezone || DEFAULT_TIMEZONE;
  const range = query.range || '30d';
  const compare = query.compare === 'none' ? 'none' : 'previous';
  const groupBy = ['day', 'week', 'month'].includes(query.groupBy) ? query.groupBy : 'day';

  let start;
  let end;

  if (range === 'custom' && query.start && query.end) {
    start = getTodayRange(timezone, new Date(`${query.start}T12:00:00Z`)).start;
    end = getTodayRange(timezone, new Date(`${query.end}T12:00:00Z`)).end;
  } else if (range === '12m') {
    const endDay = getTodayRange(timezone, reference);
    const startRef = new Date(endDay.end);
    startRef.setMonth(startRef.getMonth() - 11);
    start = getTodayRange(timezone, startRef).start;
    end = endDay.end;
  } else {
    const days = RANGE_DAYS[range] || RANGE_DAYS['30d'];
    const endDay = getTodayRange(timezone, reference);
    const startRef = new Date(endDay.end);
    startRef.setDate(startRef.getDate() - (days - 1));
    start = getTodayRange(timezone, startRef).start;
    end = endDay.end;
  }

  if (start > end) {
    const tmp = start;
    start = end;
    end = tmp;
  }

  const startDate = formatInTimeZone(start, timezone, 'yyyy-MM-dd');
  const endDate = formatInTimeZone(end, timezone, 'yyyy-MM-dd');
  const days = inclusiveCalendarDays(startDate, endDate);
  const previousEndRef = dateKeyToUtcNoon(startDate);
  previousEndRef.setUTCDate(previousEndRef.getUTCDate() - 1);
  const previousStartRef = new Date(previousEndRef);
  previousStartRef.setUTCDate(previousStartRef.getUTCDate() - (days - 1));
  const previousEnd = getTodayRange(timezone, previousEndRef).end;
  const previousStart = getTodayRange(timezone, previousStartRef).start;

  return {
    range,
    timezone,
    groupBy,
    compare,
    start,
    end,
    previousStart,
    previousEnd,
    startDate,
    endDate,
    previousStartDate: formatInTimeZone(previousStart, timezone, 'yyyy-MM-dd'),
    previousEndDate: formatInTimeZone(previousEnd, timezone, 'yyyy-MM-dd'),
  };
}

export function calculateDelta(current, previous) {
  const safeCurrent = Number(current || 0);
  const safePrevious = Number(previous || 0);
  const change = safeCurrent - safePrevious;
  return {
    current: safeCurrent,
    previous: safePrevious,
    change,
    pct: safePrevious === 0 ? null : Number(((change / safePrevious) * 100).toFixed(1)),
  };
}

export function summarizeNumeric(values = []) {
  const sorted = values
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (sorted.length === 0) {
    return { count: 0, avg: null, median: null, p90: null, min: null, max: null };
  }
  const percentile = (p) => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
  };
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    avg: Number((sum / sorted.length).toFixed(1)),
    median: percentile(50),
    p90: percentile(90),
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}

export function buildInsight({ id, title, severity = 'info', rule, evidenceCount = 0, affected = [], drilldown = [], description }) {
  return {
    id,
    title,
    severity,
    rule,
    evidenceCount,
    affected,
    drilldown,
    description,
  };
}

function cacheKey(workspaceId, endpoint, query) {
  const normalized = Object.keys(query || {})
    .sort()
    .map((key) => `${key}=${query[key]}`)
    .join('&');
  return `${workspaceId}:${endpoint}:${normalized}`;
}

/** 12 months, a year, or a custom range longer than LONG_RANGE_DAYS. */
export function isLongRangeQuery(query = {}) {
  const range = String(query?.range || '');
  if (range === '12m' || range === '1y' || range === '365d') return true;
  if (range === 'custom' && query.start && query.end) {
    const days = (Date.parse(`${query.end}T12:00:00Z`) - Date.parse(`${query.start}T12:00:00Z`)) / 864e5;
    return Number.isFinite(days) && Math.abs(days) + 1 > LONG_RANGE_DAYS;
  }
  return false;
}

/**
 * Long ranges recompute at most once per 10 minutes per key (a 12-month
 * compute is the heaviest thing Analytics does). Records the attempt.
 */
function claimLongRangeCompute(key, query) {
  if (!isLongRangeQuery(query)) return true;
  const last = lastStaleRecomputeAt.get(key);
  if (last && Date.now() - last < LONG_RANGE_STALE_RECOMPUTE_MS) return false;
  lastStaleRecomputeAt.set(key, Date.now());
  return true;
}

/**
 * One computation of one cache key. Its AbortController fires when every
 * request waiting on it has gone (see joinCompute); a background (stale)
 * recompute has no waiters to lose and always runs to the end.
 */
function startCompute(key, producer, { ttlMs, staleMaxMs, background = false, atomic = false }) {
  const controller = new AbortController();
  const job = { controller, waiters: 0, background, promise: null };
  job.promise = Promise.resolve()
    .then(() => producer(controller.signal))
    .then((value) => {
      // An abandoned compute may have stopped between stages: never cache it.
      // `atomic` producers (one query) are complete whenever they resolve.
      if (!controller.signal.aborted || atomic) {
        // A result built from older cached parts (Insights from stale
        // sections) is only as fresh as its oldest part (metadata.dataAsOf).
        const asOf = Date.parse(value?.metadata?.dataAsOf || '');
        const createdAt = Number.isFinite(asOf) ? Math.min(Date.now(), asOf) : Date.now();
        cache.set(key, { createdAt, value, retainMs: Math.max(ttlMs, staleMaxMs) });
        enforceAnalyticsCap();
      }
      return value;
    })
    .finally(() => {
      if (pendingCache.get(key) === job) pendingCache.delete(key);
    });
  // Background jobs have no caller; abandoned ones none left.
  job.promise.catch(() => {});
  pendingCache.set(key, job);
  return job;
}

function abandonJob(key, job) {
  if (job.controller.signal.aborted) return;
  job.controller.abort();
  // The next request for this key starts afresh instead of joining a
  // computation that is about to throw at its next stage check.
  if (pendingCache.get(key) === job) pendingCache.delete(key);
}

/** Wait on a computation; leaving (signal fired) abandons it when nobody else waits. */
function joinCompute(key, job, signal) {
  job.waiters += 1;
  if (!signal) return job.promise;
  return new Promise((resolve, reject) => {
    let done = false;
    const { promise: aborted, cleanup } = abortPromise(signal);
    aborted.catch((error) => {
      if (done) return;
      done = true;
      job.waiters -= 1;
      if (job.waiters <= 0 && !job.background) abandonJob(key, job);
      reject(error);
    });
    job.promise.then(
      (value) => { if (!done) { done = true; cleanup(); resolve(value); } },
      (error) => { if (!done) { done = true; cleanup(); reject(error); } },
    );
  });
}

/**
 * The analytics cache (stale-while-revalidate with in-flight dedupe).
 *   fresh hit (< ttl)       → cached value
 *   stale hit (< staleMax)  → cached value now; at most ONE background
 *                             recompute per key (none when `revalidate` is
 *                             false, the request is already gone, or a long
 *                             range recomputed in the last 10 minutes)
 *   miss                    → join the in-flight computation or start one
 * `gated` producers take a slot of analyticsLimiter (two at a time).
 * `signal` is the caller's request; when every caller of a computation has
 * left, the computation is abandoned and its result never cached.
 * Abandoning stops the computation at its next stage check only: Prisma
 * cannot cancel a query already sent, so that query keeps its analytics-pool
 * connection until it returns (or hits the pool's statement_timeout).
 * Long ranges keep a 20-minute stale window (LONG_RANGE_STALE_MAX_MS).
 */
async function withCache(workspaceId, endpoint, query, producer, {
  ttlMs = CACHE_TTL_MS,
  staleMaxMs = CACHE_STALE_MAX_MS,
  signal = null,
  revalidate = true,
  gated = false,
  atomic = false,
} = {}) {
  throwIfAborted(signal);
  const key = cacheKey(workspaceId, endpoint, query);
  if (staleMaxMs > 0 && isLongRangeQuery(query)) staleMaxMs = Math.max(staleMaxMs, LONG_RANGE_STALE_MAX_MS);
  const run = gated
    ? (jobSignal) => analyticsLimiter.run(() => {
      throwIfAborted(jobSignal);
      checkAnalyticsSessionOnce();
      return producer(jobSignal);
    }, { signal: jobSignal })
    : producer;
  const hit = cache.get(key);
  const age = hit ? Date.now() - hit.createdAt : Infinity;
  if (hit && age < ttlMs) return hit.value;

  const inflight = pendingCache.get(key);
  if (hit && age < staleMaxMs) {
    if (revalidate && !inflight && !signal?.aborted && claimLongRangeCompute(key, query)) {
      startCompute(key, run, { ttlMs, staleMaxMs, background: true, atomic });
    }
    return hit.value;
  }
  if (inflight) return joinCompute(key, inflight, signal);
  if (gated) claimLongRangeCompute(key, query);
  return joinCompute(key, startCompute(key, run, { ttlMs, staleMaxMs, atomic }), signal);
}

/** Test hooks: inspect / reset the in-memory cache state. */
export function _analyticsCacheState() {
  return { cached: cache.size, pending: pendingCache.size, running: analyticsLimiter.active, queued: analyticsLimiter.waiting };
}
export function _resetAnalyticsCache() {
  cache.clear();
  pendingCache.clear();
  lastStaleRecomputeAt.clear();
}

// Drop all cached analytics for a workspace (e.g. after feedback is submitted/deleted)
// so the next read recomputes instead of waiting out the short TTL.
export function invalidateAnalyticsCache(workspaceId) {
  const prefix = `${workspaceId}:`;
  for (const key of [...cache.keys()]) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
  for (const key of [...lastStaleRecomputeAt.keys()]) {
    if (key.startsWith(prefix)) lastStaleRecomputeAt.delete(key);
  }
}

function metadata(rangeInfo, extra = {}) {
  return {
    range: {
      key: rangeInfo.range,
      start: rangeInfo.startDate,
      end: rangeInfo.endDate,
      timezone: rangeInfo.timezone,
      groupBy: rangeInfo.groupBy,
      compare: rangeInfo.compare,
      previousStart: rangeInfo.compare === 'none' ? null : rangeInfo.previousStartDate,
      previousEnd: rangeInfo.compare === 'none' ? null : rangeInfo.previousEndDate,
    },
    caveats: [
      'Resolution analytics use resolutionTimeSeconds because closedAt/resolvedAt are sparse in the local dataset.',
      'First-response analytics show only when coverage clears the sparse-data gate; coverage rides in overview.firstResponse.coveragePct.',
      'Category analytics use Ticket Pulse category/subcategory first, then Freshservice mirror fields, then legacy ticketCategory only for historical continuity.',
      'CSAT cards show sample size because survey coverage is low.',
    ],
    generatedAt: new Date().toISOString(),
    ...extra,
  };
}

function parseCsvStrings(value) {
  if (!value) return [];
  const raw = Array.isArray(value) ? value : String(value).split(',');
  return raw.map((item) => String(item).trim()).filter(Boolean);
}

function parseCsvInts(value) {
  return parseCsvStrings(value)
    .map((item) => Number(item))
    .filter(Number.isInteger);
}

export function categoryFilterForQuery(workspaceId, query = {}) {
  const mode = getCategoryMode(workspaceId);
  if (mode === 'canonical') {
    const categoryIds = parseCsvInts(query.categoryIds);
    const subcategoryIds = parseCsvInts(query.subcategoryIds);
    let where = {};
    if (categoryIds.length > 0 && subcategoryIds.length > 0) {
      where = {
        OR: [
          { internalCategoryId: { in: categoryIds } },
          { internalSubcategoryId: { in: subcategoryIds } },
        ],
      };
    } else if (categoryIds.length > 0) {
      where = { internalCategoryId: { in: categoryIds } };
    } else if (subcategoryIds.length > 0) {
      where = { internalSubcategoryId: { in: subcategoryIds } };
    }
    return {
      mode,
      where,
      selected: { categoryIds, subcategoryIds, legacyCategories: [] },
    };
  }

  const legacyCategories = parseCsvStrings(query.legacyCategories);
  return {
    mode,
    where: legacyCategories.length > 0 ? { ticketCategory: { in: legacyCategories } } : {},
    selected: { categoryIds: [], subcategoryIds: [], legacyCategories },
  };
}

function hasWhereClause(where = {}) {
  return Object.keys(where || {}).length > 0;
}

function withCategoryWhere(baseWhere, categoryWhere = {}) {
  if (!hasWhereClause(categoryWhere)) return baseWhere;
  return {
    ...baseWhere,
    AND: [
      ...(Array.isArray(baseWhere.AND) ? baseWhere.AND : baseWhere.AND ? [baseWhere.AND] : []),
      categoryWhere,
    ],
  };
}

function ticketRelationWhere(excludeNoise, categoryWhere = {}) {
  const base = excludeNoise ? { isNoise: false } : {};
  return withCategoryWhere(base, categoryWhere);
}

function ticketBaseWhere(workspaceId, rangeInfo, excludeNoise, dateField = 'createdAt', categoryWhere = {}) {
  return withCategoryWhere({
    workspaceId,
    ...(excludeNoise ? { isNoise: false } : {}),
    [dateField]: { gte: rangeInfo.start, lte: rangeInfo.end },
  }, categoryWhere);
}

function assignmentRangeWhere(workspaceId, rangeInfo, excludeNoise = false, categoryWhere = {}) {
  return withCategoryWhere({
    workspaceId,
    ...(excludeNoise ? { isNoise: false } : {}),
    OR: [
      { firstAssignedAt: { gte: rangeInfo.start, lte: rangeInfo.end } },
      {
        firstAssignedAt: null,
        createdAt: { gte: rangeInfo.start, lte: rangeInfo.end },
      },
    ],
  }, categoryWhere);
}

function dbDateRange(rangeInfo) {
  return {
    start: new Date(`${rangeInfo.startDate}T00:00:00.000Z`),
    end: new Date(`${rangeInfo.endDate}T23:59:59.999Z`),
  };
}

function assignedAt(ticket) {
  return ticket.firstAssignedAt || ticket.createdAt;
}

// Per-row bucketing runs tens of thousands of times on a 12-month compute:
// localDateParts formats each 15-minute UTC slot once per zone (same Intl
// data, same answers as formatInTimeZone) instead of every row.
export function groupKey(date, rangeInfo) {
  if (!date) return 'unknown';
  const parts = localDateParts(date, rangeInfo.timezone);
  if (rangeInfo.groupBy === 'month') return parts.monthKey;
  if (rangeInfo.groupBy === 'week') {
    const d = new Date(`${parts.dayKey}T12:00:00Z`);
    const offset = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - offset);
    // Kept exactly as before: the Monday's UTC noon read in the zone.
    return localDateParts(d, rangeInfo.timezone).dayKey;
  }
  return parts.dayKey;
}

function timelineKeys(rangeInfo) {
  const keys = [];
  const seen = new Set();
  const cursor = dateKeyToUtcNoon(rangeInfo.startDate);
  const end = dateKeyToUtcNoon(rangeInfo.endDate);
  while (cursor <= end) {
    const key = groupKey(cursor, rangeInfo);
    if (!seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return keys;
}

function increment(map, key, amount = 1) {
  map.set(key, (map.get(key) || 0) + amount);
}

function topFromMap(map, limit = 10) {
  return Array.from(map.entries())
    .map(([name, count]) => ({ name: name || 'Unknown', count }))
    .sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)))
    .slice(0, limit);
}

function ticketPulseCategoryParts(ticket, workspaceId) {
  const normalized = normalizeTicketCategory(ticket, workspaceId);
  return {
    categoryId: normalized.categoryId,
    subcategoryId: normalized.subcategoryId,
    category: normalized.categoryName,
    subcategory: normalized.subcategoryName,
    label: normalized.categoryLabel || 'Uncategorized',
    source: normalized.categorySource,
    legacyCategory: normalized.legacyCategory,
    reviewNeeded: normalized.taxonomyReviewNeeded,
  };
}

function canonicalSkillLabel(ticket, workspaceId) {
  return ticketPulseCategoryParts(ticket, workspaceId).label;
}

export function categoryBreakdownFromTickets(tickets, limit = 10, workspaceId = null) {
  const byLabel = new Map();
  const coverage = {
    canonical: 0,
    legacyFallback: 0,
    legacy: 0,
    reviewNeeded: 0,
    unmapped: 0,
    total: tickets.length,
  };
  for (const ticket of tickets) {
    const parts = ticketPulseCategoryParts(ticket, workspaceId);
    coverage[parts.source] += 1;
    if (parts.reviewNeeded) coverage.reviewNeeded += 1;
    const row = byLabel.get(parts.label) || {
      name: parts.label,
      count: 0,
      categoryId: parts.categoryId,
      subcategoryId: parts.subcategoryId,
      canonicalCount: 0,
      legacyFallbackCount: 0,
      legacyCount: 0,
      unmappedCount: 0,
      reviewNeededCount: 0,
      source: parts.source,
    };
    row.count += 1;
    if (parts.source === 'canonical') row.canonicalCount += 1;
    if (parts.source === 'legacyFallback') row.legacyFallbackCount += 1;
    if (parts.source === 'legacy') row.legacyCount += 1;
    if (parts.source === 'unmapped') row.unmappedCount += 1;
    if (parts.reviewNeeded) row.reviewNeededCount += 1;
    if (row.canonicalCount > 0) row.source = 'canonical';
    else if (row.legacyFallbackCount > 0) row.source = 'legacyFallback';
    else if (row.legacyCount > 0) row.source = 'legacy';
    else row.source = 'unmapped';
    byLabel.set(parts.label, row);
  }
  const rows = Array.from(byLabel.values())
    .sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)))
    .slice(0, limit)
    .map((row) => ({
      ...row,
      pct: coverage.total ? Number(((row.count / coverage.total) * 100).toFixed(1)) : 0,
    }));
  return { rows, coverage };
}

function categoryIdentity(ticket, workspaceId) {
  const parts = ticketPulseCategoryParts(ticket, workspaceId);
  const categoryId = parts.categoryId ?? null;
  const subcategoryId = parts.subcategoryId ?? null;
  const categoryName = parts.category || (parts.source === 'legacy' ? parts.label : null);
  const subcategoryName = parts.subcategory || null;
  const isCanonical = getCategoryMode(workspaceId) === 'canonical';
  const categoryKey = isCanonical && categoryId
    ? `category:${categoryId}`
    : `category-label:${categoryName || parts.label || 'Uncategorized'}`;
  const leafKey = isCanonical && subcategoryId
    ? `subcategory:${subcategoryId}`
    : categoryKey;
  const label = subcategoryName && categoryName
    ? `${categoryName} / ${subcategoryName}`
    : (categoryName || parts.label || 'Uncategorized');

  return {
    ...parts,
    categoryKey,
    leafKey,
    categoryName: categoryName || 'Uncategorized',
    subcategoryName,
    label,
    isSubcategory: leafKey !== categoryKey,
  };
}

function emptyCategoryRow(identity, source = 'canonical') {
  return {
    key: identity.leafKey,
    categoryKey: identity.categoryKey,
    name: identity.label,
    categoryName: identity.categoryName,
    subcategoryName: identity.subcategoryName,
    categoryId: identity.categoryId,
    subcategoryId: identity.subcategoryId,
    source: identity.source || source,
    created: 0,
    assigned: 0,
    open: 0,
    overdue: 0,
    // Range-scoped pressure: tickets CREATED IN RANGE that are still open/overdue.
    // Drives the treemap color so size and color describe the same cohort.
    rangeOpen: 0,
    rangeOverdue: 0,
    reviewNeeded: 0,
    unmapped: 0,
    reviewTicketIds: new Set(),
    unmappedTicketIds: new Set(),
    selfPicked: 0,
    coordinatorAssigned: 0,
    appAssigned: 0,
    workflowAssigned: 0,
    unknown: 0,
    csatResponses: 0,
    csatTotal: 0,
    resolutionValues: [],
    recentTickets: [],
    automationRuns: 0,
    automationFailures: 0,
    automationRebounds: 0,
  };
}

function finalizeCategoryRow(row, totalCreated = 0) {
  const resolution = summarizeNumeric(row.resolutionValues || []);
  const reviewNeeded = row.reviewTicketIds?.size || row.reviewNeeded || 0;
  const unmapped = row.unmappedTicketIds?.size || row.unmapped || 0;
  return {
    key: row.key,
    categoryKey: row.categoryKey,
    name: row.name,
    categoryName: row.categoryName,
    subcategoryName: row.subcategoryName,
    categoryId: row.categoryId,
    subcategoryId: row.subcategoryId,
    source: row.source,
    created: row.created,
    assigned: row.assigned,
    open: row.open,
    overdue: row.overdue,
    rangeOpen: row.rangeOpen,
    rangeOverdue: row.rangeOverdue,
    reviewNeeded,
    unmapped,
    createdPct: totalCreated ? Number(((row.created / totalCreated) * 100).toFixed(1)) : 0,
    assignmentMix: {
      selfPicked: row.selfPicked,
      coordinatorAssigned: row.coordinatorAssigned,
      appAssigned: row.appAssigned,
      workflowAssigned: row.workflowAssigned,
      unknown: row.unknown,
    },
    csatAverage: row.csatResponses ? Number((row.csatTotal / row.csatResponses).toFixed(2)) : null,
    csatResponses: row.csatResponses,
    resolutionSample: resolution.count,
    medianResolutionHours: resolution.median === null ? null : Number((resolution.median / 3600).toFixed(1)),
    p90ResolutionHours: resolution.p90 === null ? null : Number((resolution.p90 / 3600).toFixed(1)),
    automationRuns: row.automationRuns,
    automationFailures: row.automationFailures,
    automationFailureRatePct: row.automationRuns ? Number(((row.automationFailures / row.automationRuns) * 100).toFixed(1)) : 0,
    automationRebounds: row.automationRebounds,
    // Pressure is RANGE-SCOPED (created-in-range tickets still open/overdue) so
    // the map's color and size tell one consistent story. All-time open/overdue
    // remain above for the detail panel's current-backlog stats.
    pressureScore: (row.rangeOpen * 2) + (row.rangeOverdue * 4) + reviewNeeded + row.automationFailures,
    recentTickets: row.recentTickets.slice(0, 15),
  };
}

function buildCategoryHierarchy(rows, mode) {
  const visibleRows = rows.filter((row) => (
    (row.created || 0) > 0
    // Canonical IT treemap is taxonomy-only. Fallback/unmapped rows stay in data-quality
    // totals, insights, and row lists, but should not become chart sections for some ranges.
    && (mode !== 'canonical' || row.source === 'canonical')
  ));
  const canonicalCategoryByName = new Map();
  if (mode === 'canonical') {
    for (const row of visibleRows) {
      if (!row.categoryId || !row.categoryName) continue;
      canonicalCategoryByName.set(String(row.categoryName).trim().toLowerCase(), {
        key: row.categoryKey,
        id: row.categoryId,
        name: row.categoryName,
      });
    }
  }
  const resolvedRows = visibleRows.map((row) => {
    const categoryName = row.categoryName || row.name;
    const canonicalCategory = mode === 'canonical' && !row.categoryId && categoryName
      ? canonicalCategoryByName.get(String(categoryName).trim().toLowerCase())
      : null;
    const unmatchedLegacyFallback = mode === 'canonical'
      && !canonicalCategory
      && !row.categoryId
      && row.source === 'legacyFallback';
    return {
      ...row,
      categoryKey: canonicalCategory?.key || (unmatchedLegacyFallback ? 'legacy-fallback' : row.categoryKey),
      categoryId: canonicalCategory?.id || row.categoryId,
      categoryName: canonicalCategory?.name || (unmatchedLegacyFallback ? 'Legacy fallback' : categoryName),
      isCategoryOnlyRow: row.key === row.categoryKey && !unmatchedLegacyFallback,
      agentLeafKey: row.key,
    };
  });
  const nodes = [];
  const categoryNodes = new Map();
  const categoryTotals = new Map();
  const categoryOnlyByCategory = new Map();
  for (const row of resolvedRows) {
    if (!categoryNodes.has(row.categoryKey)) {
      const categoryName = row.categoryName || row.name;
      categoryNodes.set(row.categoryKey, {
        id: row.categoryKey,
        name: mode === 'canonical' ? categoryName : (categoryName || 'Legacy category'),
        value: 0,
        colorValue: 0,
        custom: {
          key: row.categoryKey,
          categoryKey: row.categoryKey,
          name: categoryName,
          categoryName,
          subcategoryName: null,
          categoryId: row.categoryId,
          subcategoryId: null,
          source: row.source,
          created: 0,
          assigned: 0,
          open: 0,
          overdue: 0,
          reviewNeeded: 0,
          unmapped: 0,
          automationRuns: 0,
          automationFailures: 0,
          automationRebounds: 0,
          pressureScore: 0,
          nodeType: 'category',
        },
      });
    }
    const parent = categoryNodes.get(row.categoryKey);
    parent.value += row.created || 0;
    parent.colorValue = Math.max(parent.colorValue || 0, row.pressureScore || 0);
    const total = categoryTotals.get(row.categoryKey) || parent.custom;
    total.created += row.created || 0;
    total.assigned += row.assigned || 0;
    total.open += row.open || 0;
    total.overdue += row.overdue || 0;
    total.reviewNeeded += row.reviewNeeded || 0;
    total.unmapped += row.unmapped || 0;
    total.automationRuns += row.automationRuns || 0;
    total.automationFailures += row.automationFailures || 0;
    total.automationRebounds += row.automationRebounds || 0;
    total.pressureScore += row.pressureScore || 0;
    categoryTotals.set(row.categoryKey, total);

    if (row.isCategoryOnlyRow) {
      if (mode === 'canonical') {
        const categoryOnlyKey = `${row.categoryKey}:no-subcategory`;
        const categoryOnly = categoryOnlyByCategory.get(row.categoryKey) || {
          id: categoryOnlyKey,
          parent: row.categoryKey,
          name: 'No subcategory',
          value: 0,
          colorValue: 0,
          custom: {
            ...row,
            key: categoryOnlyKey,
            agentLeafKeys: [],
            name: 'No subcategory',
            subcategoryName: 'No subcategory',
            created: 0,
            assigned: 0,
            open: 0,
            overdue: 0,
            reviewNeeded: 0,
            unmapped: 0,
            automationRuns: 0,
            automationFailures: 0,
            automationRebounds: 0,
            pressureScore: 0,
            nodeType: 'categoryOnly',
          },
        };
        categoryOnly.value += row.created || 0;
        categoryOnly.colorValue = Math.max(categoryOnly.colorValue || 0, row.pressureScore || 0);
        categoryOnly.custom.created += row.created || 0;
        categoryOnly.custom.assigned += row.assigned || 0;
        categoryOnly.custom.open += row.open || 0;
        categoryOnly.custom.overdue += row.overdue || 0;
        categoryOnly.custom.reviewNeeded += row.reviewNeeded || 0;
        categoryOnly.custom.unmapped += row.unmapped || 0;
        categoryOnly.custom.automationRuns += row.automationRuns || 0;
        categoryOnly.custom.automationFailures += row.automationFailures || 0;
        categoryOnly.custom.automationRebounds += row.automationRebounds || 0;
        categoryOnly.custom.pressureScore += row.pressureScore || 0;
        if (!categoryOnly.custom.agentLeafKeys.includes(row.agentLeafKey)) {
          categoryOnly.custom.agentLeafKeys.push(row.agentLeafKey);
        }
        categoryOnlyByCategory.set(row.categoryKey, categoryOnly);
      }
      continue;
    }

    nodes.push({
      id: row.key,
      parent: row.categoryKey,
      name: row.subcategoryName || row.name,
      value: row.created,
      colorValue: row.pressureScore,
      custom: { ...row, nodeType: 'subcategory' },
    });
  }

  return [
    ...Array.from(categoryNodes.values()).map((node) => ({
      ...node,
      custom: categoryTotals.get(node.id) || node.custom,
    })),
    ...Array.from(categoryOnlyByCategory.values()),
    ...nodes,
  ];
}

function buildCategoryAgentLens(createdTickets = [], workspaceId, totalCreated = 0, technicianPhotos = new Map()) {
  const byAgent = new Map();

  const ensureAgent = (ticket) => {
    const techId = ticket.assignedTechId || ticket.assignedTech?.id || null;
    const key = techId ? `tech:${techId}` : 'unassigned';
    if (!byAgent.has(key)) {
      byAgent.set(key, {
        technicianId: techId,
        name: ticket.assignedTech?.name || 'Unassigned',
        photoUrl: (techId && technicianPhotos.get(techId)) || null,
        totalCreated: 0,
        categories: new Map(),
        topCategories: new Map(),
      });
    }
    return byAgent.get(key);
  };

  for (const ticket of createdTickets) {
    const identity = categoryIdentity(ticket, workspaceId);
    const agent = ensureAgent(ticket);
    agent.totalCreated += 1;

    const leaf = agent.categories.get(identity.leafKey) || {
      key: identity.leafKey,
      categoryKey: identity.categoryKey,
      name: identity.label,
      categoryName: identity.categoryName,
      subcategoryName: identity.subcategoryName,
      count: 0,
    };
    leaf.count += 1;
    agent.categories.set(identity.leafKey, leaf);

    const top = agent.topCategories.get(identity.categoryKey) || {
      key: identity.categoryKey,
      name: identity.categoryName,
      count: 0,
    };
    top.count += 1;
    agent.topCategories.set(identity.categoryKey, top);
  }

  return Array.from(byAgent.values())
    .map((agent) => ({
      ...agent,
      teamSharePct: totalCreated ? Number(((agent.totalCreated / totalCreated) * 100).toFixed(1)) : 0,
      categories: Array.from(agent.categories.values())
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      topCategories: Array.from(agent.topCategories.values())
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => b.totalCreated - a.totalCreated || a.name.localeCompare(b.name));
}

function buildCategoryAssignmentFlow(rows) {
  const byCategory = new Map();
  for (const row of rows) {
    const key = row.categoryKey || row.name;
    const current = byCategory.get(key) || {
      name: row.categoryName || row.name,
      assigned: 0,
      assignmentMix: { selfPicked: 0, coordinatorAssigned: 0, appAssigned: 0, workflowAssigned: 0, unknown: 0 },
      automationRuns: 0,
      automationFailures: 0,
      automationRebounds: 0,
    };
    current.assigned += row.assigned || 0;
    for (const [source, count] of Object.entries(row.assignmentMix || {})) {
      current.assignmentMix[source] = (current.assignmentMix[source] || 0) + (count || 0);
    }
    current.automationRuns += row.automationRuns || 0;
    current.automationFailures += row.automationFailures || 0;
    current.automationRebounds += row.automationRebounds || 0;
    byCategory.set(key, current);
  }

  const flow = [];
  for (const row of Array.from(byCategory.values()).sort((a, b) => b.assigned - a.assigned || a.name.localeCompare(b.name))) {
    for (const [source, count] of Object.entries(row.assignmentMix)) {
      if (count > 0) flow.push({ from: labelFromAssignmentSource(source), to: row.name, weight: count });
    }

    let remaining = row.assigned || 0;
    const failed = Math.min(remaining, row.automationFailures || 0);
    if (failed > 0) {
      flow.push({ from: row.name, to: 'Automation failed', weight: failed });
      remaining -= failed;
    }

    const rebounded = Math.min(remaining, row.automationRebounds || 0);
    if (rebounded > 0) {
      flow.push({ from: row.name, to: 'Rebound', weight: rebounded });
      remaining -= rebounded;
    }

    const successful = Math.min(remaining, Math.max(0, (row.automationRuns || 0) - (row.automationFailures || 0)));
    if (successful > 0) {
      flow.push({ from: row.name, to: 'Automation succeeded', weight: successful });
      remaining -= successful;
    }

    if (remaining > 0) flow.push({ from: row.name, to: 'No linked automation run', weight: remaining });
  }
  return flow;
}

function addTrendCount(map, key, label, period, amount = 1) {
  const mapKey = `${key}:${period}`;
  const row = map.get(mapKey) || { key, name: label, period, count: 0 };
  row.count += amount;
  map.set(mapKey, row);
}

export function buildCategoryIntelligence({
  workspaceId,
  rangeInfo,
  categoryMode,
  createdTickets = [],
  assignedTickets = [],
  openTickets = [],
  previousCreatedTickets = [],
  pipelineRuns = [],
  serviceAccountNames = [],
  technicianPhotos = new Map(),
  // Phase 8b: per-workspace open-scope names resolved ONCE by the caller —
  // this builder loops per ticket and must stay synchronous.
  openStatuses = OPEN_STATUSES,
}) {
  const openStatusSet = new Set(openStatuses);
  const rowsByKey = new Map();
  const previousByKey = new Map();
  const trendMap = new Map();
  const now = new Date();

  const ensureRow = (identity) => {
    if (!rowsByKey.has(identity.leafKey)) rowsByKey.set(identity.leafKey, emptyCategoryRow(identity, categoryMode));
    return rowsByKey.get(identity.leafKey);
  };

  for (const ticket of createdTickets) {
    const identity = categoryIdentity(ticket, workspaceId);
    const row = ensureRow(identity);
    row.created += 1;
    // Range-scoped pressure: this range's tickets that are still open / overdue.
    if (openStatusSet.has(ticket.status)) {
      row.rangeOpen += 1;
      if (ticket.dueBy && new Date(ticket.dueBy) < now) row.rangeOverdue += 1;
    }
    if (identity.reviewNeeded) row.reviewTicketIds.add(ticket.id);
    if (identity.source === 'unmapped') row.unmappedTicketIds.add(ticket.id);
    if (row.recentTickets.length < 20) row.recentTickets.push(compactTicket(ticket, workspaceId));
    addTrendCount(trendMap, identity.leafKey, identity.label, groupKey(ticket.createdAt, rangeInfo));
  }

  for (const ticket of previousCreatedTickets) {
    const identity = categoryIdentity(ticket, workspaceId);
    const row = previousByKey.get(identity.leafKey) || { key: identity.leafKey, name: identity.label, count: 0 };
    row.count += 1;
    previousByKey.set(identity.leafKey, row);
  }

  for (const ticket of assignedTickets) {
    const identity = categoryIdentity(ticket, workspaceId);
    const row = ensureRow(identity);
    row.assigned += 1;
    row[assignmentSource(ticket, serviceAccountNames)] += 1;
    if (Number.isFinite(ticket.resolutionTimeSeconds)) row.resolutionValues.push(ticket.resolutionTimeSeconds);
    if (ticket.csatScore !== null && ticket.csatScore !== undefined) {
      row.csatResponses += 1;
      row.csatTotal += ticket.csatScore || 0;
    }
    if (identity.reviewNeeded) row.reviewTicketIds.add(ticket.id);
  }

  for (const ticket of openTickets) {
    const identity = categoryIdentity(ticket, workspaceId);
    const row = ensureRow(identity);
    row.open += 1;
    // Parked tickets wait on purpose — never overdue (plans/PARKED_BUILD_PLAN.md).
    if (ticket.dueBy && !ticket.parkedUntil && new Date(ticket.dueBy) < now) row.overdue += 1;
    if (identity.reviewNeeded) row.reviewTicketIds.add(ticket.id);
  }

  for (const run of pipelineRuns) {
    if (!run.ticket) continue;
    const identity = categoryIdentity(run.ticket, workspaceId);
    const row = ensureRow(identity);
    row.automationRuns += 1;
    if (run.status === 'failed' || run.errorMessage || run.syncStatus === 'failed') row.automationFailures += 1;
    if (run.reboundFrom || ['rebound', 'rebound_exhausted'].includes(run.triggerSource)) row.automationRebounds += 1;
  }

  const allRows = Array.from(rowsByKey.values())
    .sort((a, b) => b.created - a.created || b.open - a.open || String(a.name).localeCompare(String(b.name)));
  const totalCreated = createdTickets.length;
  const rows = allRows.map((row) => finalizeCategoryRow(row, totalCreated));
  const trend = Array.from(trendMap.values())
    .sort((a, b) => a.period.localeCompare(b.period) || String(a.name).localeCompare(String(b.name)));

  const assignmentFlow = buildCategoryAssignmentFlow(rows);

  const previousRows = Array.from(previousByKey.values())
    .sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)))
    .slice(0, 16);

  return {
    summary: {
      categoryMode,
      totalCreated,
      totalAssigned: assignedTickets.length,
      open: openTickets.length,
      overdue: openTickets.filter((ticket) => ticket.dueBy && !ticket.parkedUntil && new Date(ticket.dueBy) < now).length,
      parked: openTickets.filter((ticket) => ticket.parkedUntil).length,
      reviewNeeded: rows.reduce((sum, row) => sum + (row.reviewNeeded || 0), 0),
      unmapped: rows.reduce((sum, row) => sum + (row.unmapped || 0), 0),
      automationRuns: rows.reduce((sum, row) => sum + (row.automationRuns || 0), 0),
      automationFailures: rows.reduce((sum, row) => sum + (row.automationFailures || 0), 0),
    },
    rows,
    hierarchy: buildCategoryHierarchy(rows, categoryMode),
    agentLens: buildCategoryAgentLens(createdTickets, workspaceId, totalCreated, technicianPhotos),
    trend,
    pressure: rows.map((row) => ({
      key: row.key,
      name: row.name,
      x: row.created,
      y: row.p90ResolutionHours ?? row.medianResolutionHours ?? 0,
      z: Math.max(1, row.open || 0),
      open: row.open,
      overdue: row.overdue,
      reviewNeeded: row.reviewNeeded,
      automationFailureRatePct: row.automationFailureRatePct,
      resolutionSample: row.resolutionSample,
    })),
    assignmentFlow,
    previousRows,
  };
}

function labelFromAssignmentSource(source) {
  return {
    appAssigned: 'Ticket Pulse assigned',
    coordinatorAssigned: 'Coordinator assigned',
    selfPicked: 'Self-picked',
    workflowAssigned: 'Assigned at creation / workflow',
    unknown: 'Source unavailable',
  }[source] || 'Source unavailable';
}

function compactTicket(ticket, workspaceId) {
  if (!ticket) return null;
  const categoryParts = ticketPulseCategoryParts(ticket, workspaceId);
  return {
    id: ticket.id,
    freshserviceTicketId: ticket.freshserviceTicketId ? String(ticket.freshserviceTicketId) : null,
    displayRef: ticketDisplayRef(ticket),
    subject: ticket.subject || '(no subject)',
    status: ticket.status,
    priority: ticket.priority,
    ticketCategory: ticket.ticketCategory || null,
    legacyCategory: categoryParts.legacyCategory,
    categoryId: categoryParts.categoryId,
    subcategoryId: categoryParts.subcategoryId,
    category: categoryParts.category,
    subcategory: categoryParts.subcategory,
    canonicalCategory: categoryParts.label,
    canonicalCategorySource: categoryParts.source,
    categoryLabel: categoryParts.label,
    categorySource: categoryParts.source,
    taxonomyReviewNeeded: categoryParts.reviewNeeded,
    skill: categoryParts.category,
    subskill: categoryParts.subcategory,
    canonicalSkill: categoryParts.label,
    createdAt: ticket.createdAt,
    firstAssignedAt: ticket.firstAssignedAt,
    dueBy: ticket.dueBy,
    frDueBy: ticket.frDueBy,
    assignedTechName: ticket.assignedTech?.name || null,
    requesterName: ticket.requester?.name || null,
    requesterEmail: ticket.requester?.email || null,
  };
}

function compactCsatTicket(ticket, workspaceId) {
  const compact = compactTicket(ticket, workspaceId);
  if (!compact) return null;
  return {
    ...compact,
    csatScore: ticket.csatScore,
    csatTotalScore: ticket.csatTotalScore,
    csatRatingText: ticket.csatRatingText || null,
    csatFeedback: ticket.csatFeedback || null,
    csatSubmittedAt: ticket.csatSubmittedAt,
  };
}

// First-party feedback record -> compact ticket row (1-5 score + 0-100 normalized + comment).
function compactFeedbackTicket(record, workspaceId) {
  const compact = compactTicket(record.ticket, workspaceId);
  if (!compact) return null;
  return {
    ...compact,
    feedbackScore: record.score,
    feedbackNormalized: record.normalizedScore,
    feedbackComment: record.comment || null,
    feedbackSubmittedAt: record.submittedAt,
  };
}

async function getServiceAccountNames() {
  const rows = await prisma.appSettings.findMany({
    where: {
      key: { in: ['service_account_names', 'SERVICE_ACCOUNT_NAMES'] },
    },
    select: { value: true },
  });
  return rows
    .flatMap((row) => {
      try {
        const parsed = JSON.parse(row.value);
        return Array.isArray(parsed) ? parsed : [row.value];
      } catch {
        return String(row.value || '').split(',');
      }
    })
    .map((name) => String(name || '').trim().toLowerCase())
    .filter(Boolean);
}

/** Below this many pickable tickets a person's AI share is not shown. */
const AI_SHARE_MIN_SAMPLE = 5;

/** Service accounts plus the workspace's integration names, API keys and OAuth clients (utils/assignerKind.js). */
async function getAssignerNamesFor(workspaceId) {
  const namesOf = (read) => Promise.resolve().then(read).catch(() => []);
  const [serviceAccountNames, keys, clients] = await Promise.all([
    getServiceAccountNames(),
    namesOf(() => prisma.apiKey.findMany({ where: { workspaceId }, select: { name: true } })),
    namesOf(() => prisma.oAuthClient.findMany({ where: { workspaceId }, select: { name: true } })),
  ]);
  return { serviceAccountNames, automationNames: [...(keys || []), ...(clients || [])].map((k) => k.name) };
}

/**
 * Who put this ticket on its technician (the rule is utils/assignerKind.js).
 *   selfPicked          — is_self_picked, or the assigner IS the assignee
 *                         ("<name> (in FreshService)" included). Includes
 *                         tickets they logged themselves; Team Balance
 *                         counts those as selfLogged (isLoggedByAssignee).
 *   appAssigned         — the Ticket Pulse service account: the AI pipeline
 *   coordinatorAssigned — any other named assigner (a person)
 *   workflowAssigned    — routed by a rule, not picked: another Ticket Pulse
 *                         actor (alert bundling, Onboarding) or an
 *                         integration's API key (ContinuIT); or no assigner
 *                         recorded, but the FreshService activity
 *                         history WAS synced cleanly and contains no
 *                         "assigned" event: FreshService set the owner at
 *                         creation (workflow / automator / email rule /
 *                         API responder). Structural, not a data gap.
 *   unknown             — no assigner recorded AND activities were never
 *                         synced or the sync errored — genuinely unknown
 *                         (self-heals via activitySyncFreshness). QA 08-25 #2.
 * Neither actor-less bucket is a technician metric; the UI must keep them
 * out of self-pick / coordinator reads.
 */
export function assignmentSource(ticket, assignerNames = []) {
  const kind = assignerKind(ticket, ticket.assignedTech?.name, assignerNames);
  if (kind === 'self' || kind === 'logged') return 'selfPicked';
  if (kind === 'ai') return 'appAssigned';
  if (kind === 'automation') return 'workflowAssigned';
  if (String(ticket.assignedBy || '').trim()) return 'coordinatorAssigned';
  if (ticket.activitiesSyncedAt && !ticket.activitiesSyncError) return 'workflowAssigned';
  return 'unknown';
}

/** The technician wrote this ticket in + New ticket and took it (utils/assignerKind.js). */
export function isLoggedByAssignee(ticket, assignerNames = []) {
  return assignerKind(ticket, ticket.assignedTech?.name, assignerNames) === 'logged';
}

// One analytics page load fires seven endpoints with identical params, and
// five of them independently ran this exact range query (four ran the open-
// tickets one) — at 90 days that was 10+ concurrent multi-JOIN reads of the
// same rows. Route them through the cache (with pending-coalescing) so a page
// load shares ONE fetch per shape. Short hard TTL, no stale serving: these
// are inputs, and the arrays are the big objects the cache cap protects.
function sharedFetchKey(rangeInfo, excludeNoise, categoryWhere) {
  return {
    s: rangeInfo?.start?.toISOString?.() || String(rangeInfo?.start || ''),
    e: rangeInfo?.end?.toISOString?.() || String(rangeInfo?.end || ''),
    n: excludeNoise ? '1' : '0',
    w: JSON.stringify(categoryWhere || {}),
  };
}

const SHARED_FETCH_OPTIONS = Object.freeze({ ttlMs: SHARED_FETCH_TTL_MS, staleMaxMs: 0, atomic: true });

async function fetchRangeTickets(workspaceId, rangeInfo, excludeNoise, categoryWhere = {}, signal = null) {
  return withCache(workspaceId, 'shared:rangeTickets', sharedFetchKey(rangeInfo, excludeNoise, categoryWhere), () => prisma.ticket.findMany({
    where: assignmentRangeWhere(workspaceId, rangeInfo, excludeNoise, categoryWhere),
    select: CATEGORY_TICKET_SELECT,
  }), { ...SHARED_FETCH_OPTIONS, signal });
}

// Created-in-range rows carry the two demand-flow extras (intake + repeat
// split) so Demand & Flow reads the same rows as Categories, not its own copy.
const CREATED_TICKET_SELECT = {
  ...CATEGORY_TICKET_SELECT,
  toEmails: true,
  noiseRuleMatched: true,
};

async function fetchCreatedTickets(workspaceId, rangeInfo, excludeNoise, categoryWhere = {}, signal = null) {
  return withCache(workspaceId, 'shared:createdTickets', sharedFetchKey(rangeInfo, excludeNoise, categoryWhere), () => prisma.ticket.findMany({
    where: ticketBaseWhere(workspaceId, rangeInfo, excludeNoise, 'createdAt', categoryWhere),
    select: CREATED_TICKET_SELECT,
  }), { ...SHARED_FETCH_OPTIONS, signal });
}

async function fetchOpenTickets(workspaceId, excludeNoise, categoryWhere = {}, signal = null) {
  return withCache(workspaceId, 'shared:openTickets', sharedFetchKey(null, excludeNoise, categoryWhere), () => _fetchOpenTicketsUncached(workspaceId, excludeNoise, categoryWhere), { ...SHARED_FETCH_OPTIONS, signal });
}

async function _fetchOpenTicketsUncached(workspaceId, excludeNoise, categoryWhere = {}) {
  return prisma.ticket.findMany({
    where: withCategoryWhere({
      workspaceId,
      ...(excludeNoise ? { isNoise: false } : {}),
      status: { in: await openStatusesFor(workspaceId) },
    }, categoryWhere),
    select: {
      id: true,
      freshserviceTicketId: true,
      subject: true,
      status: true,
      priority: true,
      createdAt: true,
      firstAssignedAt: true,
      dueBy: true,
      parkedUntil: true,
      frDueBy: true,
      ticketCategory: true,
      tpSkill: true,
      tpSubskill: true,
      internalCategoryId: true,
      internalCategory: { select: { id: true, name: true } },
      internalSubcategoryId: true,
      internalSubcategory: { select: { id: true, name: true, parentId: true, parent: { select: { name: true } } } },
      internalCategoryFit: true,
      internalSubcategoryFit: true,
      taxonomyReviewNeeded: true,
      assignedTech: { select: { id: true, name: true } },
      requester: { select: { name: true, email: true } },
    },
  });
}

// Small per-workspace id → photoUrl map so responses can attach avatars
// without dragging the ~11KB data URLs through every ticket row.
async function getTechnicianPhotoMap(workspaceId, signal = null) {
  const rows = await withCache(workspaceId, 'shared:techPhotos', {}, () => prisma.technician.findMany({
    where: { workspaceId },
    select: { id: true, photoUrl: true },
  }), { ttlMs: 5 * 60_000, staleMaxMs: 0, atomic: true, signal });
  return new Map(rows.map((t) => [t.id, t.photoUrl || null]));
}

async function periodCounts(workspaceId, rangeInfo, excludeNoise, period = 'current', categoryWhere = {}, signal = null) {
  const target = period === 'previous'
    ? { ...rangeInfo, start: rangeInfo.previousStart, end: rangeInfo.previousEnd }
    : rangeInfo;
  const [created, assignedTickets, csatTickets] = await Promise.all([
    prisma.ticket.count({ where: ticketBaseWhere(workspaceId, target, excludeNoise, 'createdAt', categoryWhere) }),
    // Current period: the same rows (same where) the shared range read
    // already holds — the overview used to read them twice per compute. The
    // previous period (compare mode) keeps its slim three-column read.
    period === 'previous'
      ? prisma.ticket.findMany({
        where: assignmentRangeWhere(workspaceId, target, excludeNoise, categoryWhere),
        select: { status: true, resolutionTimeSeconds: true, resolvedByKind: true },
      })
      : fetchRangeTickets(workspaceId, target, excludeNoise, categoryWhere, signal),
    prisma.ticket.findMany({
      where: withCategoryWhere({
        workspaceId,
        ...(excludeNoise ? { isNoise: false } : {}),
        csatScore: { not: null },
        csatSubmittedAt: { gte: target.start, lte: target.end },
      }, categoryWhere),
      select: { csatScore: true, csatTotalScore: true },
    }),
  ]);
  const closedSet = new Set(await closedStatusesFor(workspaceId));
  const resolved = assignedTickets.filter((t) => closedSet.has(t.status)).length;
  // Team total keeps Auto-help closes; how many were "by Auto-help" is its own line.
  const resolvedByAutoHelp = assignedTickets.filter((t) => closedSet.has(t.status) && isAutoHelpResolved(t)).length;
  const resolutionSeconds = summarizeNumeric(assignedTickets.map((t) => t.resolutionTimeSeconds).filter((v) => v !== null));
  const csatAverage = csatTickets.length
    ? Number((csatTickets.reduce((sum, t) => sum + (t.csatScore || 0), 0) / csatTickets.length).toFixed(2))
    : null;
  return { created, resolved, resolvedByAutoHelp, netChange: created - resolved, resolutionSeconds, csatCount: csatTickets.length, csatAverage };
}

/**
 * Options every endpoint accepts as its third argument:
 *   signal      the request's AbortSignal (routes: requestAbortSignal)
 *   revalidate  false = a stale cached copy is good enough, start no
 *               recompute for it (Insights composing its sections)
 */
function endpointCacheOptions(options = {}) {
  return { signal: options.signal || null, revalidate: options.revalidate !== false, gated: true };
}

export async function getOverview(workspaceId, query = {}, options = {}) {
  return withCache(workspaceId, 'overview', query, async (signal) => {
    const rangeInfo = parseAnalyticsRange(query);
    const excludeNoise = query.excludeNoise === 'true';
    const categoryFilter = categoryFilterForQuery(workspaceId, query);
    const [current, previous, rangeTickets, openTickets, serviceAccountNames] = await Promise.all([
      periodCounts(workspaceId, rangeInfo, excludeNoise, 'current', categoryFilter.where, signal),
      rangeInfo.compare === 'none' ? Promise.resolve(null) : periodCounts(workspaceId, rangeInfo, excludeNoise, 'previous', categoryFilter.where, signal),
      fetchRangeTickets(workspaceId, rangeInfo, excludeNoise, categoryFilter.where, signal),
      fetchOpenTickets(workspaceId, excludeNoise, categoryFilter.where, signal),
      getAssignerNamesFor(workspaceId),
    ]);
    throwIfAborted(signal);
    const categoryCoverage = categoryBreakdownFromTickets(rangeTickets, 10, workspaceId).coverage;

    const now = new Date();
    const overdueTickets = openTickets.filter((t) => t.dueBy && new Date(t.dueBy) < now);
    const firstResponseRisk = openTickets.filter((t) => t.frDueBy && new Date(t.frDueBy) < now);
    const assignmentMix = { selfPicked: 0, coordinatorAssigned: 0, appAssigned: 0, workflowAssigned: 0, unknown: 0 };
    for (const ticket of rangeTickets) {
      assignmentMix[assignmentSource(ticket, serviceAccountNames)] += 1;
    }

    // First-response times (gap plan P4.1): createdAt → firstPublicAgentReplyAt,
    // now populated from FreshService stats + TP reply writes. Coverage rides
    // along so the UI keeps its sparse-data gate honest.
    const frSeconds = rangeTickets
      .filter((t) => t.firstPublicAgentReplyAt && t.createdAt)
      .map((t) => (new Date(t.firstPublicAgentReplyAt).getTime() - new Date(t.createdAt).getTime()) / 1000)
      .filter((v) => v >= 0);
    const frSummary = summarizeNumeric(frSeconds);
    const firstResponse = {
      coveragePct: rangeTickets.length ? Number(((frSeconds.length / rangeTickets.length) * 100).toFixed(1)) : 0,
      sampleSize: frSeconds.length,
      medianHours: frSummary.median === null ? null : Number((frSummary.median / 3600).toFixed(1)),
      p90Hours: frSummary.p90 === null ? null : Number((frSummary.p90 / 3600).toFixed(1)),
    };

    // Origin split (gap plan P4.2): TP-born vs FS-born demand, deterministic.
    const originMix = {
      ticketpulse: rangeTickets.filter((t) => t.origin === 'ticketpulse').length,
      freshservice: rangeTickets.filter((t) => t.origin !== 'ticketpulse').length,
    };

    // Tag breakdown (gap plan 2 P1.4): created-in-range per tag, top 12 +
    // untagged bucket. Open counts ride along for a pressure hint.
    const tagOpenSet = new Set(await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']));
    const tagRows = new Map();
    let untagged = 0;
    for (const t of rangeTickets) {
      const tags = (t.tagLinks || []).map((l) => l.tag).filter(Boolean);
      if (!tags.length) { untagged += 1; continue; }
      for (const tag of tags) {
        const row = tagRows.get(tag.id) || { id: tag.id, name: tag.name, color: tag.color, created: 0, open: 0 };
        row.created += 1;
        if (tagOpenSet.has(t.status)) row.open += 1;
        tagRows.set(tag.id, row);
      }
    }
    const tagBreakdown = {
      rows: [...tagRows.values()].sort((a, b) => b.created - a.created).slice(0, 12),
      untagged,
      taggedPct: rangeTickets.length ? Number((((rangeTickets.length - untagged) / rangeTickets.length) * 100).toFixed(1)) : 0,
    };

    return {
      metadata: metadata(rangeInfo, { excludeNoise, categoryMode: categoryFilter.mode, categoryFilters: categoryFilter.selected }),
      cards: {
        created: rangeInfo.compare === 'none' ? { current: current.created } : calculateDelta(current.created, previous.created),
        resolved: rangeInfo.compare === 'none' ? { current: current.resolved } : calculateDelta(current.resolved, previous.resolved),
        // Of those, resolved by Auto-help (team line, never per person).
        resolvedByAutoHelp: { current: current.resolvedByAutoHelp },
        netChange: rangeInfo.compare === 'none' ? { current: current.netChange } : calculateDelta(current.netChange, previous.netChange),
        openBacklog: { current: openTickets.length },
        overdue: { current: overdueTickets.length, sample: overdueTickets.slice(0, 10).map((ticket) => compactTicket(ticket, workspaceId)) },
        firstResponseRisk: { current: firstResponseRisk.length, sample: firstResponseRisk.slice(0, 10).map((ticket) => compactTicket(ticket, workspaceId)) },
        avgResolutionHours: {
          current: current.resolutionSeconds.avg === null ? null : Number((current.resolutionSeconds.avg / 3600).toFixed(1)),
          previous: previous?.resolutionSeconds?.avg === null || !previous ? null : Number((previous.resolutionSeconds.avg / 3600).toFixed(1)),
          sampleSize: current.resolutionSeconds.count,
        },
        csat: {
          average: current.csatAverage,
          responses: current.csatCount,
          previousAverage: previous?.csatAverage ?? null,
          previousResponses: previous?.csatCount ?? null,
        },
      },
      assignmentMix,
      originMix,
      firstResponse,
      tagBreakdown,
      dataQuality: {
        rangeTicketCount: rangeTickets.length,
        resolutionTimeCoverage: rangeTickets.length
          ? Number(((rangeTickets.filter((t) => t.resolutionTimeSeconds !== null).length / rangeTickets.length) * 100).toFixed(1))
          : 0,
        csatSampleCount: current.csatCount,
        firstResponsePopulated: rangeTickets.filter((t) => t.firstPublicAgentReplyAt).length,
        categoryMode: categoryFilter.mode,
        categoryCoverage,
        canonicalClassifiedCount: categoryCoverage.canonical,
        legacyFallbackCount: categoryCoverage.legacyFallback + categoryCoverage.legacy,
        categoryReviewNeededCount: categoryCoverage.reviewNeeded,
        unclassifiedCount: categoryCoverage.unmapped,
      },
    };
  }, endpointCacheOptions(options));
}

/**
 * Intake method (QA 09-18 #2): who created the ticket and how it arrived.
 *
 * "Source" is a field an agent can pick — Field Equipment logs most of its
 * tickets by hand in FreshService with Source = Email (260 of 327). The
 * truthful signal is the FreshService creation activity ("created ticket for
 * …", actor.is_agent) when the activity feed is synced, else the To: header
 * FreshService fills only for mail it received; TP-born tickets carry their
 * own lane on the source code. Every ticket lands in exactly one bucket.
 */
export const INTAKE_LABELS = Object.freeze({
  emailed: 'E-mailed in by the requester',
  agent: 'Logged by an agent',
  portal: 'Self-service portal',
  integration: 'API & integrations',
  unknown: 'Email (creator unknown)',
});

export function classifyIntake(ticket, byAgent) {
  const source = Number(ticket?.source);
  const hasTo = Array.isArray(ticket?.toEmails) && ticket.toEmails.length > 0;
  if (ticket?.origin === 'ticketpulse') {
    if (source === 1) return 'emailed';
    if (source === 2) return 'portal';
    if (source === 103 || source === 3 || source === 9 || source === 102) return 'agent';
    if (source >= 100) return 'integration';
    return 'agent';
  }
  if (source === 1001 || source === 1002 || source === 100) return 'integration';
  if (byAgent === true) return 'agent';
  if (byAgent === false) {
    if (source === 2) return 'portal';
    return 'emailed';
  }
  // No creation activity synced for this ticket: fall back to the headers.
  if (hasTo) return 'emailed';
  if (source === 2) return 'portal';
  if (source === 1) return 'unknown';
  return 'agent';
}

async function intakeBreakdown(workspaceId, rangeInfo, createdTickets) {
  const empty = { rows: [], total: 0, emailedPct: null, agentLoggedPct: null, coverage: { withCreationActivity: 0, total: 0 }, bySource: [], agentSourcePicks: [] };
  if (!createdTickets.length) return empty;
  const byAgent = new Map();
  try {
    const rows = await Promise.resolve().then(() => prisma.$queryRaw`
      SELECT e.ticket_id, (e.raw_payload->'actor'->>'is_agent') = 'true' AS by_agent
      FROM ticket_thread_entries e
      JOIN tickets t ON t.id = e.ticket_id
      WHERE t.workspace_id = ${Number(workspaceId)}
        AND t.created_at >= ${rangeInfo.start} AND t.created_at <= ${rangeInfo.end}
        AND e.source = 'freshservice_activity'
        AND e.content LIKE 'created ticket for %'`);
    for (const r of rows || []) byAgent.set(Number(r.ticket_id), r.by_agent === true);
  } catch { /* activity feed unavailable — the fallbacks below still classify */ }

  const counts = new Map();
  const bySource = new Map(); // label -> { emailed, agent, other }
  const agentPicks = new Map(); // source label an agent picked while logging
  for (const t of createdTickets) {
    const bucket = classifyIntake(t, byAgent.has(t.id) ? byAgent.get(t.id) : null);
    increment(counts, bucket);
    const label = t.source !== null && t.source !== undefined ? ticketSourceLabel(t.source) : 'Unknown';
    const row = bySource.get(label) || { name: label, emailed: 0, agent: 0, other: 0 };
    if (bucket === 'emailed') row.emailed += 1;
    else if (bucket === 'agent') row.agent += 1;
    else row.other += 1;
    bySource.set(label, row);
    if (bucket === 'agent') increment(agentPicks, label);
  }
  const total = createdTickets.length;
  const pct = (n) => Number(((n / total) * 100).toFixed(1));
  return {
    rows: Object.keys(INTAKE_LABELS)
      .filter((k) => counts.has(k))
      .map((k) => ({ key: k, name: INTAKE_LABELS[k], count: counts.get(k), pct: pct(counts.get(k)) }))
      .sort((a, b) => b.count - a.count),
    total,
    emailedPct: pct(counts.get('emailed') || 0),
    agentLoggedPct: pct(counts.get('agent') || 0),
    coverage: { withCreationActivity: byAgent.size, total },
    bySource: Array.from(bySource.values()).sort((a, b) => (b.emailed + b.agent + b.other) - (a.emailed + a.agent + a.other)),
    agentSourcePicks: topFromMap(agentPicks, 8),
  };
}

export async function getDemandFlow(workspaceId, query = {}, options = {}) {
  return withCache(workspaceId, 'demand-flow', query, async (signal) => {
    const rangeInfo = parseAnalyticsRange(query);
    const excludeNoise = query.excludeNoise === 'true';
    const categoryFilter = categoryFilterForQuery(workspaceId, query);
    // Created-in-range rows come from the shared read (CREATED_TICKET_SELECT
    // carries toEmails + noiseRuleMatched) — no separate demand-only read.
    const [createdTickets, assignedTickets] = await Promise.all([
      fetchCreatedTickets(workspaceId, rangeInfo, excludeNoise, categoryFilter.where, signal),
      fetchRangeTickets(workspaceId, rangeInfo, excludeNoise, categoryFilter.where, signal),
    ]);
    throwIfAborted(signal);

    const trendMap = new Map();
    const priorityMap = new Map();
    const sourceMap = new Map();
    const requesterMap = new Map();
    const heatmap = new Map();
    // Each ticket lands in one bucket: a grouped copy is stored as noise but is a repeat
    // (utils/groupedCopy.js), so it counts under Repeats only and Noise means junk.
    const repeatCount = createdTickets.filter((t) => t.isNoise && isGroupedCopy(t)).length;
    const noiseCount = createdTickets.filter((t) => t.isNoise && !isGroupedCopy(t)).length;

    for (const ticket of createdTickets) {
      const key = groupKey(ticket.createdAt, rangeInfo);
      const row = trendMap.get(key) || { date: key, created: 0, resolved: 0, net: 0 };
      row.created += 1;
      row.net += 1;
      trendMap.set(key, row);
      increment(priorityMap, PRIORITY_LABELS[ticket.priority] || `P${ticket.priority || 'Unknown'}`);
      increment(sourceMap, ticket.source !== null && ticket.source !== undefined ? ticketSourceLabel(ticket.source) : 'Unknown');
      increment(requesterMap, ticket.requester?.name || ticket.requester?.email || 'Unknown requester');
      const local = localDateParts(ticket.createdAt, rangeInfo.timezone);
      increment(heatmap, `${local.weekday}|${local.hour}`);
    }

    const demandClosedSet = new Set(await closedStatusesFor(workspaceId));
    let resolvedByAutoHelp = 0;
    for (const ticket of assignedTickets) {
      if (!demandClosedSet.has(ticket.status)) continue;
      const key = groupKey(assignedAt(ticket), rangeInfo);
      const row = trendMap.get(key) || { date: key, created: 0, resolved: 0, net: 0 };
      row.resolved += 1;
      row.net -= 1;
      // Team demand keeps counting Auto-help closes as resolved; own line too.
      if (isAutoHelpResolved(ticket)) {
        row.resolvedByAutoHelp = (row.resolvedByAutoHelp || 0) + 1;
        resolvedByAutoHelp += 1;
      }
      trendMap.set(key, row);
    }
    const categoryBreakdown = categoryBreakdownFromTickets(createdTickets, 10, workspaceId);
    throwIfAborted(signal);
    const intake = await intakeBreakdown(workspaceId, rangeInfo, createdTickets);
    throwIfAborted(signal);

    return {
      metadata: metadata(rangeInfo, { excludeNoise, categoryMode: categoryFilter.mode, categoryFilters: categoryFilter.selected }),
      trend: Array.from(trendMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
      resolvedByAutoHelp,
      heatmap: Array.from(heatmap.entries()).map(([key, count]) => {
        const [day, hour] = key.split('|');
        return { day, hour: Number(hour), count };
      }),
      breakdowns: {
        priority: topFromMap(priorityMap),
        source: topFromMap(sourceMap),
        category: categoryBreakdown.rows,
        categoryCoverage: categoryBreakdown.coverage,
        requester: topFromMap(requesterMap),
        // QA 09-18 #2: how tickets actually arrived, not the source an agent picked.
        intake,
        // Both shares are of the tickets created in range (the chart's created count).
        noiseShare: shareOf(noiseCount, createdTickets.length),
        repeatShare: shareOf(repeatCount, createdTickets.length),
        createdInRange: createdTickets.length,
      },
      // Only Insights' demand-spike reads this (10 rows; the panel shows 15).
      // Was 100 tickets per payload (payload trim, Dec 2026).
      drilldown: createdTickets.slice(0, 15).map((ticket) => compactTicket(ticket, workspaceId)),
    };
  }, endpointCacheOptions(options));
}

/**
 * Demand → Tickets by department (QA 11-24, item 2). Deterministic counts, no
 * AI: tickets CREATED in the range (same range, noise switch and category
 * filter as the rest of the page), grouped by the requester's department —
 * Entra's job class without its level, renamed through the department table
 * (utils/requesterDepartment.js + the `department_map` override) — and,
 * for the page's "By city" switch, by the requester's city.
 *
 * The database does the counting: one groupBy over (requester, ticket
 * department) — a few hundred to a few thousand rows however many tickets —
 * then one read of those requesters' four profile columns (never photoUrl).
 * The ~90 distinct Entra values map to departments in JS, where the table
 * lives. "Unknown" is a ticket whose requester has no department anywhere
 * (no Entra department, no FreshService value that names one), and tickets
 * with no requester at all.
 */
export function groupTicketsByPlace(pairs = [], requestersById = new Map(), map = undefined) {
  const byDepartment = new Map();
  const byCity = new Map();
  let total = 0;
  for (const pair of pairs) {
    const count = Number(pair.count) || 0;
    if (count <= 0) continue;
    total += count;
    const profile = pair.requesterId ? requestersById.get(pair.requesterId) : null;
    // tickets.department holds the same FreshService value as the requester's.
    const person = { ...(profile || {}), department: profile?.department || pair.ticketDepartment || null };
    const department = (profile || pair.ticketDepartment) ? departmentOf(person, map) : null;
    const city = (profile || pair.ticketDepartment) ? cityOf(person, map) : null;
    increment(byDepartment, department || UNKNOWN_DEPARTMENT, count);
    increment(byCity, city || UNKNOWN_DEPARTMENT, count);
  }
  const rowsOf = (m) => [...m.entries()]
    .map(([label, count]) => ({
      label,
      count,
      pct: total ? Number(((count / total) * 100).toFixed(1)) : 0,
      unknown: label === UNKNOWN_DEPARTMENT,
    }))
    // Biggest first; Unknown always last so it never reads as a department.
    .sort((a, b) => (Number(a.unknown) - Number(b.unknown)) || (b.count - a.count) || a.label.localeCompare(b.label));
  const departments = rowsOf(byDepartment);
  const cities = rowsOf(byCity);
  const unknownOf = (rows) => rows.find((r) => r.unknown)?.count || 0;
  return {
    total,
    departments,
    cities,
    coverage: {
      departmentKnown: total - unknownOf(departments),
      cityKnown: total - unknownOf(cities),
      total,
    },
  };
}

export async function getTicketsByDepartment(workspaceId, query = {}, options = {}) {
  return withCache(workspaceId, 'tickets-by-department', query, async (signal) => {
    const rangeInfo = parseAnalyticsRange(query);
    const excludeNoise = query.excludeNoise === 'true';
    const categoryFilter = categoryFilterForQuery(workspaceId, query);
    const grouped = await prisma.ticket.groupBy({
      by: ['requesterId', 'department'],
      where: ticketBaseWhere(workspaceId, rangeInfo, excludeNoise, 'createdAt', categoryFilter.where),
      _count: { _all: true },
    });
    const requesterIds = [...new Set(grouped.map((g) => g.requesterId).filter((id) => id !== null && id !== undefined))];
    const requesters = [];
    // Chunked: a 12-month range can touch a few thousand requesters.
    for (let i = 0; i < requesterIds.length; i += 1000) {
      throwIfAborted(signal);
      const chunk = requesterIds.slice(i, i + 1000);
      requesters.push(...await prisma.requester.findMany({
        where: { id: { in: chunk } },
        select: { id: true, department: true, entraDepartment: true, entraCity: true, entraOfficeLocation: true },
      }));
    }
    throwIfAborted(signal);
    const requestersById = new Map(requesters.map((r) => [r.id, r]));
    const map = await getDepartmentMap();
    const result = groupTicketsByPlace(
      grouped.map((g) => ({ requesterId: g.requesterId, ticketDepartment: g.department, count: g._count?._all || 0 })),
      requestersById,
      map,
    );
    return {
      metadata: metadata(rangeInfo, { excludeNoise, categoryMode: categoryFilter.mode, categoryFilters: categoryFilter.selected }),
      ...result,
    };
  }, endpointCacheOptions(options));
}

export async function getCategoryIntelligence(workspaceId, query = {}, options = {}) {
  return withCache(workspaceId, 'category-intelligence', query, async (signal) => {
    const rangeInfo = parseAnalyticsRange(query);
    const excludeNoise = query.excludeNoise === 'true';
    const categoryFilter = categoryFilterForQuery(workspaceId, query);
    const previousRange = {
      ...rangeInfo,
      start: rangeInfo.previousStart,
      end: rangeInfo.previousEnd,
      startDate: rangeInfo.previousStartDate,
      endDate: rangeInfo.previousEndDate,
    };
    const relationWhere = ticketRelationWhere(excludeNoise, categoryFilter.where);
    const pipelineTicketWhere = hasWhereClause(relationWhere) ? { ticket: { is: relationWhere } } : {};
    const [
      createdTickets,
      assignedTickets,
      openTickets,
      previousCreatedTickets,
      pipelineRuns,
      serviceAccountNames,
      technicianPhotos,
    ] = await Promise.all([
      fetchCreatedTickets(workspaceId, rangeInfo, excludeNoise, categoryFilter.where, signal),
      fetchRangeTickets(workspaceId, rangeInfo, excludeNoise, categoryFilter.where, signal),
      fetchOpenTickets(workspaceId, excludeNoise, categoryFilter.where, signal),
      rangeInfo.compare === 'none'
        ? Promise.resolve([])
        : fetchCreatedTickets(workspaceId, previousRange, excludeNoise, categoryFilter.where, signal),
      prisma.assignmentPipelineRun.findMany({
        where: {
          workspaceId,
          createdAt: { gte: rangeInfo.start, lte: rangeInfo.end },
          ...pipelineTicketWhere,
        },
        select: {
          status: true,
          decision: true,
          triggerSource: true,
          reboundFrom: true,
          errorMessage: true,
          syncStatus: true,
          ticket: { select: CATEGORY_TICKET_SELECT },
        },
      }),
      getAssignerNamesFor(workspaceId),
      getTechnicianPhotoMap(workspaceId, signal),
    ]);
    throwIfAborted(signal);

    const categoryData = buildCategoryIntelligence({
      workspaceId,
      rangeInfo,
      categoryMode: categoryFilter.mode,
      createdTickets,
      assignedTickets,
      openTickets,
      previousCreatedTickets,
      pipelineRuns,
      serviceAccountNames,
      technicianPhotos,
      openStatuses: await openStatusesFor(workspaceId),
    });

    return {
      metadata: metadata(rangeInfo, { excludeNoise, categoryMode: categoryFilter.mode, categoryFilters: categoryFilter.selected }),
      ...categoryData,
      notes: categoryFilter.mode === 'canonical'
        ? ['Canonical category/subcategory metrics use Ticket Pulse hierarchy fields and fall back only where historical tickets are not migrated.']
        : ['This workspace is still on legacy category filtering, so subcategory intelligence is intentionally hidden until migration.'],
    };
  }, endpointCacheOptions(options));
}

export async function getTeamBalance(workspaceId, query = {}, options = {}) {
  return withCache(workspaceId, 'team-balance', query, async (signal) => {
    const rangeInfo = parseAnalyticsRange(query);
    const excludeNoise = query.excludeNoise === 'true';
    const categoryFilter = categoryFilterForQuery(workspaceId, query);
    const rangeBusinessDays = businessDays(rangeInfo.startDate, rangeInfo.endDate);
    const [technicians, tickets, episodes, openTickets, leaves, serviceAccountNames] = await Promise.all([
      prisma.technician.findMany({
        where: { workspaceId, isActive: true },
        // No photoUrl (an ~11KB data URL each): the Team tabs draw initials
        // and nothing reads a photo from these rows (payload trim, Dec 2026).
        select: { id: true, name: true, email: true, workStartTime: true, workEndTime: true },
        orderBy: { name: 'asc' },
      }),
      fetchRangeTickets(workspaceId, rangeInfo, excludeNoise, categoryFilter.where, signal),
      prisma.ticketAssignmentEpisode.findMany({
        where: {
          workspaceId,
          ...(hasWhereClause(categoryFilter.where) ? { ticket: { is: categoryFilter.where } } : {}),
          OR: [
            { startedAt: { gte: rangeInfo.start, lte: rangeInfo.end } },
            { endedAt: { gte: rangeInfo.start, lte: rangeInfo.end } },
          ],
        },
        select: { technicianId: true, endMethod: true, startedAt: true, endedAt: true },
      }),
      fetchOpenTickets(workspaceId, excludeNoise, categoryFilter.where, signal),
      prisma.technicianLeave.findMany({
        where: {
          workspaceId,
          status: 'APPROVED',
          leaveDate: { gte: dbDateRange(rangeInfo).start, lte: dbDateRange(rangeInfo).end },
        },
        select: {
          technicianId: true,
          leaveDate: true,
          leaveTypeName: true,
          category: true,
          isFullDay: true,
          halfDayPart: true,
        },
      }).catch(() => []),
      getAssignerNamesFor(workspaceId),
    ]);
    throwIfAborted(signal);

    const byTech = new Map(technicians.map((t) => [t.id, {
      technicianId: t.id,
      name: t.name,
      email: t.email,
      assigned: 0,
      selfPicked: 0,
      // Wrote it themselves (+ New ticket) and took it; not in selfPicked.
      selfLogged: 0,
      coordinatorAssigned: 0,
      appAssigned: 0,
      workflowAssigned: 0,
      unknown: 0,
      closed: 0,
      openNow: 0,
      // Pending + Waiting on Customer, split out of openNow — the Team Balance
      // chart labeled the combined number "Open", which misread badly for techs
      // with big pending queues (QA 07-27 #1: 59 pending + 15 open shown as 74 open).
      pendingNow: 0,
      // Parked (plans/PARKED_BUILD_PLAN.md): waiting on purpose — its own band,
      // neither open work nor pending follow-up.
      parkedNow: 0,
      rejected: 0,
      reassignedAway: 0,
      availableDays: rangeBusinessDays,
      assignedPerAvailableDay: 0,
      capacityLeaveDays: 0,
      leaveDays: 0,
      wfhDays: 0,
      leaveFullDays: 0,
      leaveHalfDays: 0,
      leaveTypes: {},
      avgResolutionHours: null,
      resolutionSample: 0,
      csatAverage: null,
      csatCount: 0,
      topCategories: {},
    }]));
    const periods = timelineKeys(rangeInfo);
    const timelineMap = new Map();
    const ensureTimelineRow = (technicianId, period) => {
      const tech = byTech.get(technicianId);
      if (!tech) return null;
      const key = `${technicianId}:${period}`;
      if (!timelineMap.has(key)) {
        timelineMap.set(key, {
          technicianId,
          name: tech.name,
          period,
          assigned: 0,
          closed: 0,
          selfPicked: 0,
          selfLogged: 0,
          coordinatorAssigned: 0,
          appAssigned: 0,
          workflowAssigned: 0,
          unknown: 0,
          rejected: 0,
          leaveDays: 0,
          wfhDays: 0,
        });
      }
      return timelineMap.get(key);
    };
    for (const tech of technicians) {
      for (const period of periods) ensureTimelineRow(tech.id, period);
    }
    const resolutionByTech = new Map();
    const csatByTech = new Map();
    const autoHelpClosedByTech = new Map();
    let unassignedTickets = 0;
    let hiddenAssignedTickets = 0;
    let autoHelpResolved = 0;

    // Phase 8b: base-aware Sets resolved once, outside the per-ticket loops.
    const teamClosedSet = new Set(await closedStatusesFor(workspaceId));
    const teamOpenBaseSet = new Set(await statusService.statusNamesForBase(workspaceId, 'Open'));

    for (const ticket of tickets) {
      if (!ticket.assignedTechId) {
        unassignedTickets += 1;
        continue;
      }
      if (!byTech.has(ticket.assignedTechId)) {
        hiddenAssignedTickets += 1;
        continue;
      }
      const row = byTech.get(ticket.assignedTechId);
      row.assigned += 1;
      // A ticket they wrote and took themselves counts as Logged, not Self.
      const assignedSource = assignmentSource(ticket, serviceAccountNames);
      const source = assignedSource === 'selfPicked' && isLoggedByAssignee(ticket, serviceAccountNames)
        ? 'selfLogged'
        : assignedSource;
      row[source] += 1;
      const period = groupKey(assignedAt(ticket), rangeInfo);
      const timelineRow = ensureTimelineRow(ticket.assignedTechId, period);
      if (timelineRow) {
        timelineRow.assigned += 1;
        timelineRow[source] += 1;
      }
      // Auto-help closes (utils/autoHelpMetrics.js) are not the agent's: out of
      // their closes, close-rate denominator, resolution time and CSAT; the
      // team summary counts them on their own line. Assignment counts stay.
      if (isAutoHelpResolved(ticket)) {
        if (teamClosedSet.has(ticket.status)) {
          autoHelpResolved += 1;
          autoHelpClosedByTech.set(ticket.assignedTechId, (autoHelpClosedByTech.get(ticket.assignedTechId) || 0) + 1);
        }
        const category = canonicalSkillLabel(ticket, workspaceId);
        row.topCategories[category] = (row.topCategories[category] || 0) + 1;
        continue;
      }
      if (teamClosedSet.has(ticket.status)) {
        row.closed += 1;
        if (timelineRow) timelineRow.closed += 1;
      }
      if (Number.isFinite(ticket.resolutionTimeSeconds)) {
        const values = resolutionByTech.get(ticket.assignedTechId) || [];
        values.push(ticket.resolutionTimeSeconds);
        resolutionByTech.set(ticket.assignedTechId, values);
      }
      if (ticket.csatScore !== null && ticket.csatScore !== undefined) {
        const values = csatByTech.get(ticket.assignedTechId) || [];
        values.push(ticket.csatScore);
        csatByTech.set(ticket.assignedTechId, values);
      }
      const category = canonicalSkillLabel(ticket, workspaceId);
      row.topCategories[category] = (row.topCategories[category] || 0) + 1;
    }
    for (const ticket of openTickets) {
      const id = ticket.assignedTech?.id;
      if (!id || !byTech.has(id)) continue;
      const row = byTech.get(id);
      if (ticket.parkedUntil) row.parkedNow += 1;
      else if (teamOpenBaseSet.has(ticket.status)) row.openNow += 1;
      else row.pendingNow += 1; // Pending-base statuses and 'Waiting on Customer'
    }
    for (const episode of episodes) {
      if (!byTech.has(episode.technicianId)) continue;
      if (episode.endMethod === 'rejected') {
        byTech.get(episode.technicianId).rejected += 1;
        const period = groupKey(episode.endedAt || episode.startedAt, rangeInfo);
        const timelineRow = ensureTimelineRow(episode.technicianId, period);
        if (timelineRow) timelineRow.rejected += 1;
      }
      if (episode.endMethod === 'reassigned') byTech.get(episode.technicianId).reassignedAway += 1;
    }
    for (const leave of leaves) {
      if (!byTech.has(leave.technicianId)) continue;
      const row = byTech.get(leave.technicianId);
      const leaveAmount = leave.isFullDay ? 1 : 0.5;
      const leaveDateKey = leave.leaveDate.toISOString().slice(0, 10);
      const label = leave.leaveTypeName || leave.category || 'Leave';
      const normalizedLabel = label.trim().toLowerCase();
      const normalizedCategory = String(leave.category || '').trim().toLowerCase();
      const isWfh = normalizedLabel === 'wfh' || normalizedLabel.includes('work from home') || normalizedCategory === 'wfh';

      if (isWfh) {
        row.wfhDays += leaveAmount;
        const period = groupKey(dateKeyToUtcNoon(leave.leaveDate.toISOString().slice(0, 10)), rangeInfo);
        const timelineRow = ensureTimelineRow(leave.technicianId, period);
        if (timelineRow) timelineRow.wfhDays += leaveAmount;
      } else {
        row.leaveDays += leaveAmount;
        if (isBusinessDateKey(leaveDateKey)) row.capacityLeaveDays += leaveAmount;
        if (leave.isFullDay) row.leaveFullDays += 1;
        else row.leaveHalfDays += 1;
        row.leaveTypes[label] = (row.leaveTypes[label] || 0) + leaveAmount;
        const period = groupKey(dateKeyToUtcNoon(leaveDateKey), rangeInfo);
        const timelineRow = ensureTimelineRow(leave.technicianId, period);
        if (timelineRow) timelineRow.leaveDays += leaveAmount;
      }
    }
    for (const [techId, values] of resolutionByTech.entries()) {
      const row = byTech.get(techId);
      const summary = summarizeNumeric(values);
      row.resolutionSample = summary.count;
      row.avgResolutionHours = summary.avg === null ? null : Number((summary.avg / 3600).toFixed(1));
    }
    for (const [techId, values] of csatByTech.entries()) {
      const row = byTech.get(techId);
      row.csatCount = values.length;
      row.csatAverage = values.length
        ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2))
        : null;
    }
    for (const row of byTech.values()) {
      row.availableDays = Number(Math.max(0, rangeBusinessDays - row.capacityLeaveDays).toFixed(1));
      row.assignedPerAvailableDay = row.availableDays > 0
        ? Number((row.assigned / row.availableDays).toFixed(1))
        : null;
      row.closeRatePct = agentCloseRatePct(row.closed, row.assigned, autoHelpClosedByTech.get(row.technicianId) || 0);
      row.selfPickRatePct = row.assigned ? Number(((row.selfPicked / row.assigned) * 100).toFixed(1)) : 0;
      // AI share (21 Oct 2026): of this person's tickets that needed an owner
      // picked (self, coordinator or AI; rule-routed, unattributed and their
      // own logged tickets left out), how many the AI picked. How work
      // reached them, not a score.
      row.aiPickable = row.selfPicked + row.coordinatorAssigned + row.appAssigned;
      row.aiSharePct = row.aiPickable >= AI_SHARE_MIN_SAMPLE
        ? Math.round((row.appAssigned / row.aiPickable) * 100)
        : null;
      row.rejectionRatePct = row.assigned ? Number(((row.rejected / row.assigned) * 100).toFixed(1)) : 0;
      row.topCategories = Object.entries(row.topCategories)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 3);
      row.leaveTypes = Object.entries(row.leaveTypes)
        .map(([name, days]) => ({ name, days }))
        .sort((a, b) => b.days - a.days);
    }

    const rows = Array.from(byTech.values());
    const assignedCounts = rows.map((r) => r.assigned);
    const representedAssigned = rows.reduce((sum, row) => sum + row.assigned, 0);
    const avg = assignedCounts.length ? assignedCounts.reduce((a, b) => a + b, 0) / assignedCounts.length : 0;
    const variance = assignedCounts.length
      ? assignedCounts.reduce((sum, n) => sum + ((n - avg) ** 2), 0) / assignedCounts.length
      : 0;
    const stdDev = Math.sqrt(variance);
    const rawBalanceScore = avg > 0 ? Math.max(0, Math.round(100 - ((stdDev / avg) * 100))) : 100;
    const rateValues = rows
      .map((row) => row.assignedPerAvailableDay)
      .filter((value) => Number.isFinite(value));
    const rateAvg = rateValues.length ? rateValues.reduce((a, b) => a + b, 0) / rateValues.length : 0;
    const rateVariance = rateValues.length
      ? rateValues.reduce((sum, n) => sum + ((n - rateAvg) ** 2), 0) / rateValues.length
      : 0;
    const rateStdDev = Math.sqrt(rateVariance);
    const balanceScore = rateAvg > 0 ? Math.max(0, Math.round(100 - ((rateStdDev / rateAvg) * 100))) : 100;
    const activeCapacityDays = rows.reduce((sum, row) => sum + (row.availableDays || 0), 0);

    const now = new Date();
    const ageBuckets = { under4h: 0, h4to8: 0, h8to24: 0, over24h: 0 };
    for (const ticket of openTickets) {
      const ageHours = (now - new Date(ticket.createdAt)) / 36e5;
      if (ageHours < 4) ageBuckets.under4h += 1;
      else if (ageHours < 8) ageBuckets.h4to8 += 1;
      else if (ageHours < 24) ageBuckets.h8to24 += 1;
      else ageBuckets.over24h += 1;
    }

    return {
      metadata: metadata(rangeInfo, { excludeNoise, categoryMode: categoryFilter.mode, categoryFilters: categoryFilter.selected }),
      summary: {
        activeTechnicians: technicians.length,
        rangeBusinessDays,
        totalAssigned: representedAssigned,
        rangeTickets: tickets.length,
        unassignedTickets,
        hiddenAssignedTickets,
        excludedFromDistribution: unassignedTickets + hiddenAssignedTickets,
        avgAssignedPerTech: Number(avg.toFixed(1)),
        avgAssignedPerAvailableDay: activeCapacityDays > 0
          ? Number((representedAssigned / activeCapacityDays).toFixed(1))
          : 0,
        stdDev: Number(stdDev.toFixed(1)),
        rawBalanceScore,
        balanceScore,
        spread: assignedCounts.length ? Math.max(...assignedCounts) - Math.min(...assignedCounts) : 0,
        availableDayRateSpread: rateValues.length ? Number((Math.max(...rateValues) - Math.min(...rateValues)).toFixed(1)) : 0,
        openAgeBuckets: ageBuckets,
        // Resolved by Auto-help in range (team line, never per person).
        autoHelpResolved,
      },
      technicians: rows.sort((a, b) => a.name.localeCompare(b.name)),
      timeline: Array.from(timelineMap.values()).sort((a, b) => a.period.localeCompare(b.period) || a.name.localeCompare(b.name)),
      notes: [
        'Team Balance is sorted alphabetically and avoids ranked winner/loser framing by design.',
        'Balance Score uses assignments per available weekday, subtracting OFF/OTHER leave days from either Vacation Tracker or shared mailbox sync.',
      ],
    };
  }, endpointCacheOptions(options));
}

export async function getQuality(workspaceId, query = {}, options = {}) {
  return withCache(workspaceId, 'quality', query, async (signal) => {
    const rangeInfo = parseAnalyticsRange(query);
    const excludeNoise = query.excludeNoise === 'true';
    const categoryFilter = categoryFilterForQuery(workspaceId, query);
    const [tickets, csatTickets, openTickets, feedbackRecords] = await Promise.all([
      fetchRangeTickets(workspaceId, rangeInfo, excludeNoise, categoryFilter.where, signal),
      prisma.ticket.findMany({
        where: withCategoryWhere({
          workspaceId,
          ...(excludeNoise ? { isNoise: false } : {}),
          csatScore: { not: null },
          csatSubmittedAt: { gte: rangeInfo.start, lte: rangeInfo.end },
        }, categoryFilter.where),
        orderBy: { csatSubmittedAt: 'desc' },
        select: {
          id: true,
          freshserviceTicketId: true,
          nativeNumber: true,
          origin: true,
          mirrorState: true,
          subject: true,
          status: true,
          priority: true,
          ticketCategory: true,
          tpSkill: true,
          tpSubskill: true,
          internalCategoryId: true,
          internalCategory: { select: { id: true, name: true } },
          internalSubcategoryId: true,
          internalSubcategory: { select: { id: true, name: true, parentId: true, parent: { select: { name: true } } } },
          internalCategoryFit: true,
          internalSubcategoryFit: true,
          taxonomyReviewNeeded: true,
          csatScore: true,
          csatTotalScore: true,
          csatRatingText: true,
          csatFeedback: true,
          csatSubmittedAt: true,
          requester: { select: { name: true, email: true } },
          assignedTech: { select: { name: true } },
        },
      }),
      fetchOpenTickets(workspaceId, excludeNoise, categoryFilter.where, signal),
      prisma.ticketFeedback.findMany({
        where: {
          workspaceId,
          submittedAt: { gte: rangeInfo.start, lte: rangeInfo.end },
          ticket: ticketRelationWhere(excludeNoise, categoryFilter.where),
        },
        orderBy: { submittedAt: 'desc' },
        select: {
          ticketId: true,
          score: true,
          normalizedScore: true,
          comment: true,
          submittedAt: true,
          ticket: {
            select: {
              id: true,
              freshserviceTicketId: true,
              nativeNumber: true,
              origin: true,
              mirrorState: true,
              subject: true,
              status: true,
              priority: true,
              ticketCategory: true,
              tpSkill: true,
              tpSubskill: true,
              internalCategoryId: true,
              internalCategory: { select: { id: true, name: true } },
              internalSubcategoryId: true,
              internalSubcategory: { select: { id: true, name: true, parentId: true, parent: { select: { name: true } } } },
              internalCategoryFit: true,
              internalSubcategoryFit: true,
              taxonomyReviewNeeded: true,
              requester: { select: { name: true, email: true } },
              assignedTech: { select: { name: true } },
            },
          },
        },
      }),
    ]);
    throwIfAborted(signal);

    const resolution = summarizeNumeric(tickets.map((t) => t.resolutionTimeSeconds).filter((v) => v !== null));
    const resolutionBuckets = { under4h: 0, h4to8: 0, h8to24: 0, d1to3: 0, over3d: 0 };
    for (const ticket of tickets) {
      if (!Number.isFinite(ticket.resolutionTimeSeconds)) continue;
      const hours = ticket.resolutionTimeSeconds / 3600;
      if (hours < 4) resolutionBuckets.under4h += 1;
      else if (hours < 8) resolutionBuckets.h4to8 += 1;
      else if (hours < 24) resolutionBuckets.h8to24 += 1;
      else if (hours < 72) resolutionBuckets.d1to3 += 1;
      else resolutionBuckets.over3d += 1;
    }

    const csatTrendMap = new Map();
    for (const ticket of csatTickets) {
      const key = groupKey(ticket.csatSubmittedAt, rangeInfo);
      const row = csatTrendMap.get(key) || { date: key, responses: 0, total: 0, average: null };
      row.responses += 1;
      row.total += ticket.csatScore || 0;
      row.average = Number((row.total / row.responses).toFixed(2));
      csatTrendMap.set(key, row);
    }
    const lowCsat = csatTickets.filter((t) => t.csatScore !== null && t.csatScore <= 2);

    const feedbackTrendMap = new Map();
    for (const f of feedbackRecords) {
      const key = groupKey(f.submittedAt, rangeInfo);
      const row = feedbackTrendMap.get(key) || { date: key, responses: 0, total: 0, average: null };
      row.responses += 1;
      row.total += f.normalizedScore || 0;
      row.average = Number((row.total / row.responses).toFixed(1));
      feedbackTrendMap.set(key, row);
    }
    const lowFeedback = feedbackRecords.filter((f) => f.score !== null && f.score <= 2);

    // Unified satisfaction across both sources, deduped per ticket (first-party wins).
    // Top-2-box "satisfied": first-party score >= 4, or FreshService CSAT >= 3.
    const ratingByTicket = new Map();
    for (const t of csatTickets) {
      if (t.csatScore === null || t.csatScore === undefined) continue;
      ratingByTicket.set(t.id, { source: 'csat', satisfied: t.csatScore >= 3, normalized: ((t.csatScore - 1) / 3) * 100 });
    }
    for (const f of feedbackRecords) {
      ratingByTicket.set(f.ticketId, { source: 'feedback', satisfied: f.score >= 4, normalized: f.normalizedScore });
    }
    const unifiedRatings = Array.from(ratingByTicket.values());
    const satisfiedCount = unifiedRatings.filter((u) => u.satisfied).length;
    const csatOnlyCount = unifiedRatings.filter((u) => u.source === 'csat').length;

    const now = new Date();
    const agingBuckets = { under1d: 0, d1to3: 0, d3to7: 0, over7d: 0 };
    for (const ticket of openTickets) {
      const days = (now - new Date(ticket.createdAt)) / 864e5;
      if (days < 1) agingBuckets.under1d += 1;
      else if (days < 3) agingBuckets.d1to3 += 1;
      else if (days < 7) agingBuckets.d3to7 += 1;
      else agingBuckets.over7d += 1;
    }

    return {
      metadata: metadata(rangeInfo, { excludeNoise, categoryMode: categoryFilter.mode, categoryFilters: categoryFilter.selected }),
      resolution: {
        seconds: resolution,
        hours: {
          avg: resolution.avg === null ? null : Number((resolution.avg / 3600).toFixed(1)),
          median: resolution.median === null ? null : Number((resolution.median / 3600).toFixed(1)),
          p90: resolution.p90 === null ? null : Number((resolution.p90 / 3600).toFixed(1)),
        },
        buckets: resolutionBuckets,
        // Team resolution keeps Auto-help closes; how many there were is its own line.
        autoHelpResolved: tickets.filter((t) => t.resolutionTimeSeconds !== null && t.resolutionTimeSeconds !== undefined && isAutoHelpResolved(t)).length,
      },
      openAging: agingBuckets,
      csat: {
        responses: csatTickets.length,
        average: csatTickets.length
          ? Number((csatTickets.reduce((sum, t) => sum + (t.csatScore || 0), 0) / csatTickets.length).toFixed(2))
          : null,
        trend: Array.from(csatTrendMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
        lowScoreCount: lowCsat.length,
        lowScoreTickets: lowCsat.slice(0, 25).map((ticket) => compactCsatTicket(ticket, workspaceId)),
        recentResponses: csatTickets.slice(0, 100).map((ticket) => compactCsatTicket(ticket, workspaceId)),
      },
      feedback: {
        responses: feedbackRecords.length,
        average: feedbackRecords.length
          ? Number((feedbackRecords.reduce((sum, f) => sum + (f.normalizedScore || 0), 0) / feedbackRecords.length).toFixed(1))
          : null,
        averageScore: feedbackRecords.length
          ? Number((feedbackRecords.reduce((sum, f) => sum + (f.score || 0), 0) / feedbackRecords.length).toFixed(2))
          : null,
        trend: Array.from(feedbackTrendMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
        lowScoreCount: lowFeedback.length,
        lowScoreTickets: lowFeedback.slice(0, 25).map((f) => compactFeedbackTicket(f, workspaceId)).filter(Boolean),
        // 100 (was 25): the panel lists every response in range, low ones first (4.4.36).
        recentResponses: feedbackRecords.slice(0, 100).map((f) => compactFeedbackTicket(f, workspaceId)).filter(Boolean),
      },
      satisfaction: {
        responses: unifiedRatings.length,
        satisfiedCount,
        topTwoBoxPct: unifiedRatings.length ? Number(((satisfiedCount / unifiedRatings.length) * 100).toFixed(1)) : null,
        average: unifiedRatings.length
          ? Number((unifiedRatings.reduce((sum, u) => sum + u.normalized, 0) / unifiedRatings.length).toFixed(1))
          : null,
        bySource: { feedback: feedbackRecords.length, csat: csatOnlyCount, total: unifiedRatings.length },
      },
    };
  }, endpointCacheOptions(options));
}

export async function getAutomationOps(workspaceId, query = {}, options = {}) {
  return withCache(workspaceId, 'automation-ops', query, async (signal) => {
    const rangeInfo = parseAnalyticsRange(query);
    const excludeNoise = query.excludeNoise === 'true';
    const categoryFilter = categoryFilterForQuery(workspaceId, query);
    const relationWhere = ticketRelationWhere(excludeNoise, categoryFilter.where);
    const pipelineTicketWhere = hasWhereClause(relationWhere)
      ? { ticket: { is: relationWhere } }
      : {};
    const pipelineRunWhere = {
      workspaceId,
      createdAt: { gte: rangeInfo.start, lte: rangeInfo.end },
      ...pipelineTicketWhere,
    };
    const [runs, steps, syncLogs, backfillRuns, dailyReviewRuns, recommendationCounts, autoAssignedRuns] = await Promise.all([
      prisma.assignmentPipelineRun.findMany({
        where: pipelineRunWhere,
        select: {
          id: true,
          ticketId: true,
          status: true,
          decision: true,
          triggerSource: true,
          totalDurationMs: true,
          errorMessage: true,
          createdAt: true,
          decidedAt: true,
          syncStatus: true,
          reboundFrom: true,
        },
      }),
      prisma.assignmentPipelineStep.findMany({
        where: { pipelineRun: pipelineRunWhere },
        select: { stepName: true, status: true, durationMs: true, errorMessage: true },
      }),
      prisma.syncLog.findMany({
        where: { workspaceId, startedAt: { gte: rangeInfo.start, lte: rangeInfo.end } },
        select: { syncType: true, status: true, recordsProcessed: true, startedAt: true, completedAt: true, errorMessage: true },
        orderBy: { startedAt: 'desc' },
        take: 500,
      }),
      prisma.backfillRun.findMany({
        where: { workspaceId, startedAt: { gte: rangeInfo.start, lte: rangeInfo.end } },
        orderBy: { startedAt: 'desc' },
        take: 20,
      }),
      prisma.assignmentDailyReviewRun.findMany({
        where: { workspaceId, createdAt: { gte: rangeInfo.start, lte: rangeInfo.end } },
        select: { id: true, reviewDate: true, status: true, totalDurationMs: true, totalTokensUsed: true, createdAt: true, completedAt: true },
        orderBy: { createdAt: 'desc' },
        take: 30,
      }),
      prisma.assignmentDailyReviewRecommendation.groupBy({
        by: ['kind', 'status', 'severity'],
        where: { workspaceId, createdAt: { gte: rangeInfo.start, lte: rangeInfo.end } },
        _count: { _all: true },
      }),
      prisma.assignmentPipelineRun.findMany({
        where: { workspaceId, decision: 'auto_assigned', createdAt: { gte: rangeInfo.start, lte: rangeInfo.end } },
        select: { id: true, ticketId: true, assignedTechId: true, decidedAt: true, createdAt: true },
      }),
    ]);

    throwIfAborted(signal);
    // Routing accuracy: did the auto-assigned pick hold, or did a human move
    // the ticket within 7 days? Joined through assignment episodes so only the
    // episode this run actually opened (tech match, started at/after the
    // decision) counts against the pick.
    const autoTicketIds = [...new Set(autoAssignedRuns.map((run) => run.ticketId))];
    const autoEpisodes = autoTicketIds.length
      ? await prisma.ticketAssignmentEpisode.findMany({
        where: { workspaceId, ticketId: { in: autoTicketIds } },
        select: { ticketId: true, technicianId: true, startedAt: true, endedAt: true, endMethod: true },
      })
      : [];
    throwIfAborted(signal);
    const episodesByTicket = new Map();
    for (const episode of autoEpisodes) {
      const list = episodesByTicket.get(episode.ticketId) || [];
      list.push(episode);
      episodesByTicket.set(episode.ticketId, list);
    }
    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
    const heldPctOf = (total, reassigned) => (total ? Math.round((1 - reassigned / total) * 100) : null);
    let reassignedWithin7d = 0;
    const routingWeeks = new Map();
    for (const run of autoAssignedRuns) {
      const anchor = run.decidedAt || run.createdAt;
      const episode = (episodesByTicket.get(run.ticketId) || [])
        .filter((e) => e.technicianId === run.assignedTechId && e.startedAt >= anchor)
        .sort((a, b) => a.startedAt - b.startedAt)[0] || null;
      const reassigned = Boolean(
        episode
        && episode.endMethod === 'reassigned'
        && episode.endedAt
        && episode.endedAt.getTime() <= episode.startedAt.getTime() + SEVEN_DAYS_MS,
      );
      if (reassigned) reassignedWithin7d += 1;
      const week = groupKey(run.createdAt, { groupBy: 'week', timezone: rangeInfo.timezone });
      const weekRow = routingWeeks.get(week) || { week, total: 0, reassigned: 0 };
      weekRow.total += 1;
      if (reassigned) weekRow.reassigned += 1;
      routingWeeks.set(week, weekRow);
    }
    const routingAccuracy = {
      autoAssignedTotal: autoAssignedRuns.length,
      reassignedWithin7d,
      heldPct: heldPctOf(autoAssignedRuns.length, reassignedWithin7d),
      weeklyTrend: Array.from(routingWeeks.values())
        .map((row) => ({ ...row, heldPct: heldPctOf(row.total, row.reassigned) }))
        .sort((a, b) => a.week.localeCompare(b.week)),
    };

    const funnel = {};
    const triggerSources = {};
    const pipelineTrend = new Map();
    // Rebounds count UNIQUE tickets with at least one rebound run — the same
    // deliberate definition Assignment Review uses ("a single ticket bounced
    // 3 times" must not read as 3 rebounds). Trend buckets apply the same
    // rule per bucket (unique rebounding tickets within that period).
    const reboundTicketKeys = new Set();
    for (const run of runs) {
      const key = run.decision || run.status || 'unknown';
      funnel[key] = (funnel[key] || 0) + 1;
      triggerSources[run.triggerSource || 'unknown'] = (triggerSources[run.triggerSource || 'unknown'] || 0) + 1;
      const isRebound = Boolean(run.reboundFrom || ['rebound', 'rebound_exhausted'].includes(run.triggerSource));
      const reboundKey = run.ticketId !== null && run.ticketId !== undefined ? `t:${run.ticketId}` : `run:${run.id}`;
      if (isRebound) reboundTicketKeys.add(reboundKey);
      const period = groupKey(run.createdAt, rangeInfo);
      const trendRow = pipelineTrend.get(period) || { period, runs: 0, errors: 0, reboundTicketKeys: new Set(), durationValues: [] };
      trendRow.runs += 1;
      if (run.errorMessage || run.status === 'failed') trendRow.errors += 1;
      if (isRebound) trendRow.reboundTicketKeys.add(reboundKey);
      if (Number.isFinite(run.totalDurationMs)) trendRow.durationValues.push(run.totalDurationMs);
      pipelineTrend.set(period, trendRow);
    }

    const stepMap = new Map();
    for (const step of steps) {
      const row = stepMap.get(step.stepName) || { stepName: step.stepName, completed: 0, failed: 0, skipped: 0, durations: [] };
      row[step.status] = (row[step.status] || 0) + 1;
      if (Number.isFinite(step.durationMs)) row.durations.push(step.durationMs);
      stepMap.set(step.stepName, row);
    }

    const syncCounts = {};
    const syncTrend = new Map();
    let staleStarted = 0;
    const now = new Date();
    for (const log of syncLogs) {
      const key = `${log.syncType || 'unknown'}:${log.status || 'unknown'}`;
      syncCounts[key] = (syncCounts[key] || 0) + 1;
      if (log.status === 'started' && now - new Date(log.startedAt) > 30 * 60 * 1000) staleStarted += 1;
      const period = groupKey(log.startedAt, rangeInfo);
      const trendRow = syncTrend.get(period) || { period, total: 0, completed: 0, failed: 0, started: 0, recordsProcessed: 0 };
      trendRow.total += 1;
      if (log.status === 'completed') trendRow.completed += 1;
      else if (log.status === 'failed') trendRow.failed += 1;
      else if (log.status === 'started') trendRow.started += 1;
      trendRow.recordsProcessed += Number(log.recordsProcessed || 0);
      syncTrend.set(period, trendRow);
    }
    const failedSyncs = syncLogs.filter((l) => l.status === 'failed').length;
    throwIfAborted(signal);
    const [parks, urgentResponse] = await Promise.all([
      parkStatsForRange(workspaceId, rangeInfo),
      urgentResponseStatsForRange(workspaceId, rangeInfo),
    ]);
    throwIfAborted(signal);

    return {
      metadata: metadata(rangeInfo, { excludeNoise, categoryMode: categoryFilter.mode, categoryFilters: categoryFilter.selected }),
      pipeline: {
        totalRuns: runs.length,
        funnel,
        triggerSources,
        // Unique tickets with >=1 rebound in range (Assignment Review parity).
        rebounds: reboundTicketKeys.size,
        trend: Array.from(pipelineTrend.values()).map((row) => {
          const durations = summarizeNumeric(row.durationValues);
          return {
            period: row.period,
            runs: row.runs,
            errors: row.errors,
            rebounds: row.reboundTicketKeys.size,
            avgDurationMs: durations.avg,
          };
        }).sort((a, b) => a.period.localeCompare(b.period)),
        durationMs: summarizeNumeric(runs.map((r) => r.totalDurationMs).filter((v) => v !== null)),
        errorRuns: runs.filter((r) => r.errorMessage).slice(0, 20),
      },
      steps: Array.from(stepMap.values()).map((row) => {
        const durations = summarizeNumeric(row.durations);
        return { ...row, durations: undefined, avgDurationMs: durations.avg, p90DurationMs: durations.p90 };
      }).sort((a, b) => (b.failed || 0) - (a.failed || 0) || a.stepName.localeCompare(b.stepName)),
      sync: {
        total: syncLogs.length,
        failed: failedSyncs,
        failureRatePct: syncLogs.length ? Number(((failedSyncs / syncLogs.length) * 100).toFixed(1)) : 0,
        staleStarted,
        counts: syncCounts,
        trend: Array.from(syncTrend.values()).sort((a, b) => a.period.localeCompare(b.period)),
        recentFailures: syncLogs.filter((l) => l.status === 'failed').slice(0, 20),
      },
      backfills: backfillRuns.map((run) => ({
        id: run.id,
        status: run.status,
        startDate: run.startDate,
        endDate: run.endDate,
        progressPct: run.progressPct,
        ticketsProcessed: run.ticketsProcessed,
        ticketsTotal: run.ticketsTotal,
        elapsedMs: run.elapsedMs,
        errorMessage: run.errorMessage,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
      })),
      dailyReviews: {
        runs: dailyReviewRuns,
        recommendations: recommendationCounts.map((row) => ({
          kind: row.kind,
          status: row.status,
          severity: row.severity,
          count: row._count._all,
        })),
      },
      routingAccuracy,
      // Parked (plans/PARKED_BUILD_PLAN.md): how parking is used in the range.
      // "Parked 3+ times" is a coaching signal about a ticket, never a ranking.
      parks,
      // Urgent response (plans/URGENT_RESPONSE_PLAN.md): what the rule did in
      // the range, by layer, live and Shadow apart. Counts of tickets only —
      // never who they left or who they went to.
      urgentResponse,
    };
  }, endpointCacheOptions(options));
}

/**
 * Automation Ops, first section: how often the AI's pick stands (QA 10-13
 * item 16). The counting rules are in aiPickAccuracy.js; this adds the
 * workspace's own names (statuses, service accounts, categories) and the
 * page's range + category filter, behind the shared SWR cache. Noise is
 * always left out here, whatever the page's noise switch says.
 */
async function aiPickAccuracyFull(workspaceId, query = {}, options = {}) {
  return withCache(workspaceId, 'ai-pick-accuracy', query, async (signal) => {
    const rangeInfo = parseAnalyticsRange(query);
    const categoryFilter = categoryFilterForQuery(workspaceId, query);
    const [inputs, terminalStatuses, serviceAccountNames, config] = await Promise.all([
      fetchPickInputs(prisma, {
        workspaceId,
        start: rangeInfo.start,
        end: rangeInfo.end,
        ticketWhere: categoryFilter.where,
        ticketSelect: {
          ticketCategory: true,
          tpSkill: true,
          tpSubskill: true,
          taxonomyReviewNeeded: true,
          internalCategoryId: true,
          internalCategory: { select: { id: true, name: true } },
          internalSubcategoryId: true,
          internalSubcategory: { select: { id: true, name: true, parentId: true, parent: { select: { name: true } } } },
        },
      }),
      Promise.resolve().then(() => closedStatusesFor(workspaceId)).catch(() => ['Resolved', 'Closed']),
      Promise.resolve().then(() => getServiceAccountNames()).catch(() => []),
      Promise.resolve().then(() => prisma.assignmentConfig.findUnique({
        where: { workspaceId },
        select: { isEnabled: true, autoAssign: true, excludedGroupIds: true, observeOnlyGroupIds: true },
      })).catch(() => null),
    ]);
    throwIfAborted(signal);
    const result = computePickAccuracy({
      ...inputs,
      tickets: inputs.tickets.map((ticket) => ({
        ...ticket,
        displayRef: ticketDisplayRef(ticket),
        // Top level only. A workspace still on legacy categories falls back
        // to the Ticket Pulse category when the ticket has one.
        category: normalizeTicketCategory(ticket, workspaceId).categoryName
          || ticket.internalCategory?.name
          || ticket.internalSubcategory?.parent?.name
          || null,
      })),
      terminalStatuses: terminalStatuses?.length ? terminalStatuses : ['Resolved', 'Closed'],
      serviceAccountNames,
      start: rangeInfo.start,
      end: rangeInfo.end,
      now: new Date(),
      weekKeyOf: (date) => groupKey(date, { groupBy: 'week', timezone: rangeInfo.timezone }),
    });
    return {
      metadata: metadata(rangeInfo, { categoryMode: categoryFilter.mode, categoryFilters: categoryFilter.selected }),
      // How this workspace is set up today, so the page can say which of the
      // two readings applies. Counts only: no group ids, no names.
      setup: config ? {
        enabled: Boolean(config.isEnabled),
        autoAssign: Boolean(config.autoAssign),
        suggestOnlyGroups: (config.excludedGroupIds || []).length,
        shadowGroups: (config.observeOnlyGroupIds || []).length,
      } : null,
      ...result,
    };
  }, endpointCacheOptions(options));
}

export async function getAiPickAccuracy(workspaceId, query = {}, options = {}) {
  // The per-ticket rows stay server-side; the page asks for them only when
  // someone downloads the CSV.
  const summary = { ...(await aiPickAccuracyFull(workspaceId, query, options)) };
  delete summary.rows;
  return summary;
}

export async function getAiPickAccuracyExport(workspaceId, query = {}, options = {}) {
  const full = await aiPickAccuracyFull(workspaceId, query, options);
  return { metadata: full.metadata, rows: pickAccuracyExportRows(full) };
}

const URGENT_RESPONSE_COUNT_KEYS = ['redirected', 'held', 'moved', 'raiseMoved', 'clockMoved', 'toldOwnerAway', 'teamTold', 'coordinator', 'onCallAssigned', 'undone'];
const URGENT_RESPONSE_ACTION_KEYS = {
  held: 'held', told_owner_away: 'toldOwnerAway', team_told: 'teamTold', coordinator: 'coordinator', on_call_assigned: 'onCallAssigned', undone: 'undone',
};

export async function urgentResponseStatsForRange(workspaceId, rangeInfo) {
  try {
    const { default: settingsService } = await import('./urgentResponse/settingsService.js');
    const mode = await settingsService.getMode(workspaceId);
    // One bounded read: at most layers x actions x 2 groups, whatever the range.
    const groups = await prisma.urgentResponseAction.groupBy({
      by: ['layer', 'action', 'shadow'],
      where: { workspaceId, createdAt: { gte: rangeInfo.start, lte: rangeInfo.end } },
      _count: { _all: true },
    });
    if (mode === 'off' && !groups.length) return null;
    const empty = () => Object.fromEntries(URGENT_RESPONSE_COUNT_KEYS.map((k) => [k, 0]));
    const out = { mode, live: empty(), shadow: empty() };
    for (const g of groups) {
      const side = out[g.shadow ? 'shadow' : 'live'];
      const n = g._count?._all || 0;
      if (g.action === 'redirected') {
        if (g.layer === 'assign') side.redirected += n;
      } else if (g.action === 'moved') {
        side.moved += n;
        if (g.layer === 'raise') side.raiseMoved += n;
        else if (g.layer === 'clock') side.clockMoved += n;
      } else if (URGENT_RESPONSE_ACTION_KEYS[g.action]) {
        side[URGENT_RESPONSE_ACTION_KEYS[g.action]] += n;
      }
    }
    return out;
  } catch {
    return null;
  }
}

async function parkStatsForRange(workspaceId, rangeInfo) {
  try {
    const where = { workspaceId, parkedAt: { gte: rangeInfo.start, lte: rangeInfo.end } };
    const [created, byEnd, repeat] = await Promise.all([
      prisma.ticketPark.count({ where }),
      prisma.ticketPark.groupBy({ by: ['endReason'], where: { workspaceId, endedAt: { gte: rangeInfo.start, lte: rangeInfo.end } }, _count: { _all: true } }),
      prisma.ticketPark.groupBy({ by: ['ticketId'], where: { workspaceId }, _count: { _all: true }, having: { ticketId: { _count: { gte: 3 } } } }),
    ]);
    const ended = Object.fromEntries(byEnd.map((r) => [r.endReason || 'unknown', r._count._all]));
    return {
      created,
      woke: ended.woke || 0,
      extended: ended.extended || 0,
      endedEarly: (ended.requester_replied || 0) + (ended.status_changed || 0) + (ended.unparked || 0),
      closedWhileParked: ended.closed || 0,
      parkedThreePlusTickets: repeat.length,
    };
  } catch {
    return null;
  }
}

// The insight panel shows 15 drilldown rows; drilldowns carry ids, names and
// counts, never the categories' recent-ticket lists or technician photos
// (they used to repeat every category row with 15 tickets, up to 4 times).
const INSIGHT_DRILLDOWN_LIMIT = 15;
const INSIGHT_SECTION_ENDPOINTS = ['overview', 'demand-flow', 'team-balance', 'quality', 'automation-ops', 'category-intelligence'];

export function categoryDrilldownRows(rows = [], limit = INSIGHT_DRILLDOWN_LIMIT) {
  return rows.slice(0, limit).map((row) => ({
    key: row.key,
    categoryKey: row.categoryKey,
    categoryId: row.categoryId ?? null,
    subcategoryId: row.subcategoryId ?? null,
    name: row.name,
    created: row.created,
    open: row.open,
    overdue: row.overdue,
    reviewNeeded: row.reviewNeeded,
    unmapped: row.unmapped,
    resolutionSample: row.resolutionSample,
    medianResolutionHours: row.medianResolutionHours,
    p90ResolutionHours: row.p90ResolutionHours,
    automationRuns: row.automationRuns,
    automationFailures: row.automationFailures,
    automationFailureRatePct: row.automationFailureRatePct,
  }));
}

export function technicianDrilldownRows(technicians = []) {
  return technicians.map((row) => ({
    technicianId: row.technicianId,
    name: row.name,
    assigned: row.assigned,
    openNow: row.openNow,
    pendingNow: row.pendingNow,
    parkedNow: row.parkedNow,
    closed: row.closed,
    rejected: row.rejected,
    availableDays: row.availableDays,
    assignedPerAvailableDay: row.assignedPerAvailableDay,
    leaveDays: row.leaveDays,
    wfhDays: row.wfhDays,
  }));
}

/**
 * Insights composes the six section endpoints. A section already cached for
 * this query — fresh or stale — is used as it is (revalidate: false starts no
 * recompute from here); only a missing section is computed, through the same
 * two-at-a-time gate. Insights itself is not gated (its sections are), so it
 * can never deadlock waiting for a slot it holds.
 */
export async function getInsights(workspaceId, query = {}, options = {}) {
  return withCache(workspaceId, 'insights', query, async (signal) => {
    const rangeInfo = parseAnalyticsRange(query);
    const excludeNoise = query.excludeNoise === 'true';
    const categoryFilter = categoryFilterForQuery(workspaceId, query);
    const sectionOptions = { signal, revalidate: false };
    const [overview, demand, team, quality, ops, categories] = await Promise.all([
      getOverview(workspaceId, query, sectionOptions),
      getDemandFlow(workspaceId, query, sectionOptions),
      getTeamBalance(workspaceId, query, sectionOptions),
      getQuality(workspaceId, query, sectionOptions),
      getAutomationOps(workspaceId, query, sectionOptions),
      getCategoryIntelligence(workspaceId, query, sectionOptions),
    ]);
    throwIfAborted(signal);
    // The insights are only as fresh as the oldest section they were built
    // from; that age rides in metadata.dataAsOf and dates the cache entry.
    const sectionTimes = INSIGHT_SECTION_ENDPOINTS
      .map((endpoint) => cache.get(cacheKey(workspaceId, endpoint, query))?.createdAt)
      .filter(Number.isFinite);
    const dataAsOf = new Date(sectionTimes.length ? Math.min(...sectionTimes) : Date.now()).toISOString();

    const insights = [];
    if (overview.cards.created.pct !== null && overview.cards.created.pct >= 25 && overview.cards.created.current >= 10) {
      insights.push(buildInsight({
        id: 'demand-spike',
        title: 'Ticket demand is elevated',
        severity: overview.cards.created.pct >= 50 ? 'warning' : 'info',
        rule: 'Current created-ticket count is at least 25% above the previous comparable period and has at least 10 tickets.',
        evidenceCount: overview.cards.created.current,
        affected: [`${overview.cards.created.pct}% vs previous period`],
        drilldown: demand.drilldown.slice(0, 10),
      }));
    }
    if (overview.cards.netChange.current > 0) {
      insights.push(buildInsight({
        id: 'backlog-growth',
        title: 'Backlog grew during this period',
        severity: overview.cards.netChange.current >= 10 ? 'warning' : 'info',
        rule: 'Created tickets minus closed/resolved tickets assigned in the range is positive.',
        evidenceCount: overview.cards.netChange.current,
        affected: [`Open backlog now: ${overview.cards.openBacklog.current}`],
        drilldown: demand.trend.filter((row) => row.net > 0).slice(0, 10),
      }));
    }
    if (overview.cards.overdue.current > 0) {
      insights.push(buildInsight({
        id: 'overdue-risk',
        title: 'Open tickets are past due',
        severity: overview.cards.overdue.current >= 5 ? 'critical' : 'warning',
        rule: 'Open/Pending tickets with dueBy earlier than now.',
        evidenceCount: overview.cards.overdue.current,
        affected: ['Current open queue'],
        drilldown: overview.cards.overdue.sample,
      }));
    }
    if (team.summary.balanceScore < 70 && team.summary.totalAssigned >= team.summary.activeTechnicians) {
      insights.push(buildInsight({
        id: 'load-imbalance',
        title: 'Assignments are unevenly distributed',
        severity: team.summary.balanceScore < 50 ? 'warning' : 'info',
        rule: 'Team balance score is below 70 after comparing assignments per available weekday across active technicians.',
        evidenceCount: team.summary.totalAssigned,
        affected: [`Balance score: ${team.summary.balanceScore}`, `Rate spread: ${team.summary.availableDayRateSpread}`],
        drilldown: technicianDrilldownRows(team.technicians),
      }));
    }
    if (quality.openAging.over7d > 0) {
      insights.push(buildInsight({
        id: 'stale-open-tickets',
        title: 'Some open tickets are older than 7 days',
        severity: quality.openAging.over7d >= 5 ? 'warning' : 'info',
        rule: 'Open/Pending ticket age exceeds seven days.',
        evidenceCount: quality.openAging.over7d,
        affected: ['Open queue aging bucket'],
        drilldown: quality.openAging,
      }));
    }
    if (ops.sync.failureRatePct >= 5 && ops.sync.total >= 10) {
      insights.push(buildInsight({
        id: 'sync-degradation',
        title: 'Sync reliability needs attention',
        severity: ops.sync.failureRatePct >= 15 ? 'critical' : 'warning',
        rule: 'Sync failure rate is at least 5% over a range with at least 10 sync log entries.',
        evidenceCount: ops.sync.failed,
        affected: [`Failure rate: ${ops.sync.failureRatePct}%`],
        drilldown: ops.sync.recentFailures,
      }));
    }
    if (overview.dataQuality.resolutionTimeCoverage < 80 && overview.dataQuality.rangeTicketCount >= 10) {
      insights.push(buildInsight({
        id: 'weak-resolution-coverage',
        title: 'Resolution-time coverage is weak',
        severity: 'info',
        rule: 'Less than 80% of range tickets have resolutionTimeSeconds populated.',
        evidenceCount: overview.dataQuality.rangeTicketCount,
        affected: [`Coverage: ${overview.dataQuality.resolutionTimeCoverage}%`],
        drilldown: [],
      }));
    }
    if (quality.csat.responses > 0 && quality.csat.average !== null && quality.csat.average < 3) {
      insights.push(buildInsight({
        id: 'csat-warning',
        title: 'CSAT average is below target',
        severity: 'warning',
        rule: 'Average CSAT score in the selected range is below 3.0.',
        evidenceCount: quality.csat.responses,
        affected: [`Average: ${quality.csat.average}`],
        drilldown: quality.csat.lowScoreTickets.slice(0, INSIGHT_DRILLDOWN_LIMIT),
      }));
    }
    if (demand.breakdowns.category[0]?.count >= 10 && demand.breakdowns.category[0].count >= (overview.cards.created.current * 0.35)) {
      insights.push(buildInsight({
        id: 'category-concentration',
        title: 'Demand is concentrated in one category',
        severity: 'info',
        rule: 'Top Ticket Pulse category/subcategory path has at least 10 tickets and at least 35% of created demand; legacy category is used only where canonical values are missing.',
        evidenceCount: demand.breakdowns.category[0].count,
        affected: [demand.breakdowns.category[0].name],
        drilldown: demand.breakdowns.category,
      }));
    }
    const fastRiser = categories.rows
      .map((row) => {
        const previous = categories.previousRows.find((item) => item.key === row.key)?.count || 0;
        return {
          ...row,
          previous,
          change: row.created - previous,
          pct: previous === 0 ? null : Number((((row.created - previous) / previous) * 100).toFixed(1)),
        };
      })
      .filter((row) => row.created >= 5 && (row.change >= 5 || row.pct >= 50))
      .sort((a, b) => b.change - a.change)[0];
    if (fastRiser) {
      insights.push(buildInsight({
        id: 'category-rising',
        title: 'A category is rising quickly',
        severity: fastRiser.change >= 10 ? 'warning' : 'info',
        rule: 'Category created-ticket volume increased materially versus the previous comparable period.',
        evidenceCount: fastRiser.created,
        affected: [fastRiser.name, `Change: +${fastRiser.change}`],
        drilldown: (fastRiser.recentTickets || []).slice(0, INSIGHT_DRILLDOWN_LIMIT),
      }));
    }
    const slowCategory = categories.rows
      .filter((row) => row.resolutionSample >= 5 && row.p90ResolutionHours !== null)
      .sort((a, b) => b.p90ResolutionHours - a.p90ResolutionHours)[0];
    if (slowCategory && slowCategory.p90ResolutionHours >= 72) {
      insights.push(buildInsight({
        id: 'category-slow-resolution',
        title: 'A category has slow resolution outcomes',
        severity: slowCategory.p90ResolutionHours >= 120 ? 'warning' : 'info',
        rule: 'Category p90 resolution is at least 72 hours with at least five resolved samples.',
        evidenceCount: slowCategory.resolutionSample,
        affected: [slowCategory.name, `P90: ${slowCategory.p90ResolutionHours}h`],
        drilldown: categoryDrilldownRows(categories.rows),
      }));
    }
    const reviewSpike = categories.rows.find((row) => row.reviewNeeded >= 5);
    if (reviewSpike) {
      insights.push(buildInsight({
        id: 'category-review-needed',
        title: 'Category classification needs review',
        severity: reviewSpike.reviewNeeded >= 10 ? 'warning' : 'info',
        rule: 'One category/subcategory has at least five tickets flagged for taxonomy review.',
        evidenceCount: reviewSpike.reviewNeeded,
        affected: [reviewSpike.name],
        drilldown: categoryDrilldownRows(categories.rows),
      }));
    }
    if (categories.summary.unmapped >= 5) {
      insights.push(buildInsight({
        id: 'category-unmapped-drift',
        title: 'Some tickets are not classified',
        severity: categories.summary.unmapped >= 15 ? 'warning' : 'info',
        rule: 'The selected range includes at least five tickets with no usable category value.',
        evidenceCount: categories.summary.unmapped,
        affected: ['Category data quality'],
        drilldown: categoryDrilldownRows(categories.rows.filter((row) => row.unmapped > 0)),
      }));
    }
    const automationMismatch = categories.rows.find((row) => row.automationRuns >= 5 && row.automationFailureRatePct >= 20);
    if (automationMismatch) {
      insights.push(buildInsight({
        id: 'category-automation-mismatch',
        title: 'Automation is struggling in one category',
        severity: automationMismatch.automationFailureRatePct >= 40 ? 'warning' : 'info',
        rule: 'A category has at least five assignment pipeline runs and a failure rate of at least 20%.',
        evidenceCount: automationMismatch.automationFailures,
        affected: [automationMismatch.name, `${automationMismatch.automationFailureRatePct}% failure rate`],
        drilldown: categoryDrilldownRows(categories.rows),
      }));
    }

    return {
      metadata: metadata(rangeInfo, { excludeNoise, categoryMode: categoryFilter.mode, categoryFilters: categoryFilter.selected, dataAsOf }),
      insights,
      emptyState: insights.length === 0
        ? 'No deterministic insight rules crossed their thresholds for this range.'
        : null,
    };
  }, { signal: options.signal || null, revalidate: options.revalidate !== false });
}

export async function getCategoryMetadata(workspaceId) {
  return withCache(workspaceId, 'categories', {}, async () => {
    const categoryMode = getCategoryMode(workspaceId);
    if (categoryMode === 'canonical') {
      const categories = await competencyRepository.getActiveCategories(workspaceId);
      return {
        categoryMode,
        categories,
        categoryTree: competencyRepository.buildCategoryTree(categories),
        legacyCategories: [],
      };
    }

    // Main client, not the analytics pool: this small lookup also serves the
    // Dashboard's category filter and must never queue behind heavy reads.
    const rows = await mainPrisma.ticket.findMany({
      where: {
        workspaceId,
        ticketCategory: { not: null },
      },
      distinct: ['ticketCategory'],
      select: { ticketCategory: true },
      orderBy: { ticketCategory: 'asc' },
    });

    return {
      categoryMode,
      categories: [],
      categoryTree: [],
      legacyCategories: rows.map((row) => row.ticketCategory).filter(Boolean),
    };
  });
}

export default {
  parseAnalyticsRange,
  calculateDelta,
  summarizeNumeric,
  buildInsight,
  categoryFilterForQuery,
  categoryBreakdownFromTickets,
  getOverview,
  getDemandFlow,
  getTicketsByDepartment,
  getTeamBalance,
  getQuality,
  getAutomationOps,
  getAiPickAccuracy,
  getAiPickAccuracyExport,
  getCategoryIntelligence,
  getInsights,
  getCategoryMetadata,
};
