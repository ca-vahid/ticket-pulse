/**
 * Knowledge → Gaps: coverage of the workspace's own categories (QA 12-18 #1).
 *
 * Built from the workspace's category tree (competency_categories: top-level
 * categories and their subcategories), not from a hand-kept topic list. Per
 * subcategory, over the last 90 days:
 *
 *   tickets    tickets filed under it (open, resolved and closed all count;
 *              noise, spam and deleted tickets do not)
 *   articles   PUBLISHED Library articles filed under it (an article carries
 *              its own categoryId / subcategoryId, set in the editor)
 *   score      tickets / (articles + 1): many tickets and few or no
 *              articles is a big number. Plain arithmetic, no model call.
 *
 * Tickets with a category but no subcategory, and articles filed for the
 * whole category, get a "No subcategory" row of their own, so nothing is
 * dropped. Inactive (retired) categories are left out.
 *
 * Cached for 30 minutes per workspace; the Gaps tab's Recalculate button
 * passes refresh. Every read is soft: a failure gives an empty list.
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';

export const COVERAGE_DAYS = 90;
const CACHE_MS = 30 * 60 * 1000;
const MAX_CATEGORIES = 2000;
/** One article for this many tickets or more is "thin". */
export const THIN_TICKETS_PER_ARTICLE = 10;

const soft = (fn, fallback, label) => Promise.resolve().then(fn).catch((err) => {
  logger.warn(`Knowledge category coverage: ${label} unavailable (${err.message})`);
  return fallback;
});

export const gapScore = (tickets, articles) => Math.round((tickets / (articles + 1)) * 10) / 10;

/** "none" (tickets, no article), "thin" (one article per 10+ tickets), "ok", or "quiet" (no tickets). */
export function gapLevel(tickets, articles) {
  if (!tickets) return 'quiet';
  if (!articles) return 'none';
  return tickets / articles >= THIN_TICKETS_PER_ARTICLE ? 'thin' : 'ok';
}

const countOf = (row) => Number(row?._count?._all ?? row?._count ?? 0) || 0;

/**
 * Pure: the category tree + grouped counts -> categories with their
 * subcategory rows, sorted by gap. `ticketCounts` and `articleCounts` are
 * Prisma groupBy rows ({ internalCategoryId, internalSubcategoryId, _count })
 * and ({ categoryId, subcategoryId, _count }).
 */
export function buildCategoryCoverage({ categories = [], ticketCounts = [], articleCounts = [] }) {
  const active = categories.filter((c) => c && c.isActive !== false);
  const tops = active.filter((c) => !c.parentId);
  const topIds = new Set(tops.map((c) => c.id));
  const subs = active.filter((c) => c.parentId && topIds.has(c.parentId));
  const subParent = new Map(subs.map((s) => [s.id, s.parentId]));

  // key: `${categoryId}:${subcategoryId || 0}`
  const tickets = new Map();
  const articles = new Map();
  const add = (map, catId, subId, n) => {
    const sub = subId && subParent.has(Number(subId)) ? Number(subId) : 0;
    // A subcategory always belongs to its own parent, whatever the row says.
    const cat = sub ? subParent.get(sub) : Number(catId);
    if (!topIds.has(cat)) return;
    const key = `${cat}:${sub}`;
    map.set(key, (map.get(key) || 0) + n);
  };
  for (const r of ticketCounts) add(tickets, r.internalCategoryId, r.internalSubcategoryId, countOf(r));
  for (const r of articleCounts) add(articles, r.categoryId, r.subcategoryId, countOf(r));

  const row = (cat, sub) => {
    const key = `${cat.id}:${sub ? sub.id : 0}`;
    const t = tickets.get(key) || 0;
    const a = articles.get(key) || 0;
    return {
      id: sub ? sub.id : null,
      name: sub ? sub.name : 'No subcategory',
      tickets: t,
      articles: a,
      score: gapScore(t, a),
      level: gapLevel(t, a),
    };
  };
  const byGap = (a, b) => (b.score - a.score) || (b.tickets - a.tickets) || a.name.localeCompare(b.name);

  const out = tops.map((cat) => {
    const children = subs.filter((s) => s.parentId === cat.id);
    const rows = children.map((s) => row(cat, s));
    const loose = row(cat, null);
    // The "No subcategory" row only when something is filed there (or the category has no subcategories at all).
    if (loose.tickets || loose.articles || !children.length) rows.push({ ...loose, name: children.length ? 'No subcategory' : cat.name });
    rows.sort(byGap);
    const t = rows.reduce((s, r) => s + r.tickets, 0);
    const a = rows.reduce((s, r) => s + r.articles, 0);
    return {
      id: cat.id,
      name: cat.name,
      tickets: t,
      articles: a,
      topScore: rows.length ? Math.max(...rows.map((r) => r.score)) : 0,
      gaps: rows.filter((r) => r.level === 'none' || r.level === 'thin').length,
      subcategories: rows,
    };
  });
  out.sort((a, b) => (b.topScore - a.topScore) || (b.tickets - a.tickets) || a.name.localeCompare(b.name));
  return out;
}

class KnowledgeCategoryCoverageService {
  constructor() { this.cache = new Map(); }

  clearCache(workspaceId = null) {
    if (workspaceId === null) this.cache.clear();
    else this.cache.delete(Number(workspaceId));
  }

  async coverage(workspaceId, { refresh = false, now = new Date() } = {}) {
    const ws = Number(workspaceId);
    const hit = this.cache.get(ws);
    if (!refresh && hit && Date.now() - hit.at < CACHE_MS) return { ...hit.data, cached: true };
    const data = await this.compute(ws, { now });
    this.cache.set(ws, { at: Date.now(), data });
    return data;
  }

  async compute(workspaceId, { now = new Date() } = {}) {
    const ws = Number(workspaceId);
    const since = new Date(now.getTime() - COVERAGE_DAYS * 86400e3);
    const [categories, ticketCounts, articleCounts] = await Promise.all([
      soft(() => prisma.competencyCategory.findMany({
        where: { workspaceId: ws, isActive: true },
        select: { id: true, name: true, parentId: true, isActive: true, sortOrder: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        take: MAX_CATEGORIES,
      }), [], 'categories'),
      soft(() => prisma.ticket.groupBy({
        by: ['internalCategoryId', 'internalSubcategoryId'],
        where: {
          workspaceId: ws,
          createdAt: { gte: since },
          internalCategoryId: { not: null },
          isNoise: false,
          status: { notIn: ['Deleted', 'Spam'] },
        },
        _count: { _all: true },
      }), [], 'ticket counts'),
      soft(() => prisma.knowledgeArticle.groupBy({
        by: ['categoryId', 'subcategoryId'],
        where: { workspaceId: ws, status: 'published', categoryId: { not: null } },
        _count: { _all: true },
      }), [], 'article counts'),
    ]);
    const list = buildCategoryCoverage({ categories: categories || [], ticketCounts: ticketCounts || [], articleCounts: articleCounts || [] });
    return {
      generatedAt: new Date(),
      days: COVERAGE_DAYS,
      totals: {
        tickets: list.reduce((s, c) => s + c.tickets, 0),
        articles: list.reduce((s, c) => s + c.articles, 0),
        gaps: list.reduce((s, c) => s + c.gaps, 0),
      },
      categories: list,
    };
  }
}

const knowledgeCategoryCoverageService = new KnowledgeCategoryCoverageService();
export default knowledgeCategoryCoverageService;
export { KnowledgeCategoryCoverageService };
