import { jest } from '@jest/globals';

/**
 * QA 12-18 #1: the Gaps tab's coverage is built from the workspace's own
 * category tree. Per subcategory: tickets in 90 days vs published articles,
 * a gap score, sorted by gap; loose tickets/articles get a "No subcategory"
 * row; inactive categories are left out; results are cached and soft.
 */
const prismaMock = {
  competencyCategory: { findMany: jest.fn() },
  ticket: { groupBy: jest.fn() },
  knowledgeArticle: { groupBy: jest.fn() },
};
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const {
  default: service, buildCategoryCoverage, gapLevel, gapScore, COVERAGE_DAYS,
} = await import('../src/services/knowledgeCategoryCoverageService.js');

// Invented taxonomy.
const CATEGORIES = [
  { id: 1, name: 'Accounts & Access', parentId: null, isActive: true },
  { id: 11, name: 'Password reset', parentId: 1, isActive: true },
  { id: 12, name: 'MFA', parentId: 1, isActive: true },
  { id: 13, name: 'Shared mailbox', parentId: 1, isActive: true },
  { id: 2, name: 'Printing', parentId: null, isActive: true },
  { id: 21, name: 'Plotter', parentId: 2, isActive: true },
  { id: 3, name: 'Phones', parentId: null, isActive: true }, // no subcategories
  { id: 4, name: 'Old stuff', parentId: null, isActive: false },
  { id: 41, name: 'Fax', parentId: 4, isActive: true }, // parent retired
];
const g = (internalCategoryId, internalSubcategoryId, n) => ({ internalCategoryId, internalSubcategoryId, _count: { _all: n } });
const a = (categoryId, subcategoryId, n) => ({ categoryId, subcategoryId, _count: { _all: n } });

const TICKETS = [g(1, 11, 30), g(1, 12, 12), g(1, null, 4), g(2, 21, 2), g(3, null, 9), g(4, 41, 50), g(1, 21, 3)];
const ARTICLES = [a(1, 11, 3), a(1, 12, 0), a(1, null, 1), a(2, 21, 1), a(4, 41, 0)];

describe('buildCategoryCoverage', () => {
  const list = buildCategoryCoverage({ categories: CATEGORIES, ticketCounts: TICKETS, articleCounts: ARTICLES });

  test('one entry per active top category, sorted by its biggest gap', () => {
    expect(list.map((c) => c.name)).toEqual(['Accounts & Access', 'Phones', 'Printing']);
  });

  test('subcategory rows: tickets, articles, score and level, sorted by gap', () => {
    const access = list[0];
    expect(access.subcategories.map((r) => [r.name, r.tickets, r.articles, r.score, r.level])).toEqual([
      ['MFA', 12, 0, 12, 'none'],
      ['Password reset', 30, 3, 7.5, 'thin'],
      ['No subcategory', 4, 1, 2, 'ok'],
      ['Shared mailbox', 0, 0, 0, 'quiet'],
    ]);
    expect(access.tickets).toBe(46);
    expect(access.articles).toBe(4);
    expect(access.gaps).toBe(2);
  });

  test('a subcategory row is placed under its own parent, whatever the ticket says', () => {
    const printing = list.find((c) => c.name === 'Printing');
    // g(1, 21, 3): category 1 but subcategory 21 (a Printing subcategory).
    expect(printing.subcategories).toEqual([{ id: 21, name: 'Plotter', tickets: 5, articles: 1, score: 2.5, level: 'ok' }]);
  });

  test('a category without subcategories is one row under its own name', () => {
    const phones = list.find((c) => c.name === 'Phones');
    expect(phones.subcategories).toEqual([{ id: null, name: 'Phones', tickets: 9, articles: 0, score: 9, level: 'none' }]);
  });

  test('retired categories and their subcategories are left out', () => {
    expect(list.some((c) => c.name === 'Old stuff')).toBe(false);
  });

  test('score and level', () => {
    expect(gapScore(0, 0)).toBe(0);
    expect(gapScore(40, 0)).toBe(40);
    expect(gapScore(40, 3)).toBe(10);
    expect(gapLevel(0, 2)).toBe('quiet');
    expect(gapLevel(3, 0)).toBe('none');
    expect(gapLevel(20, 2)).toBe('thin');
    expect(gapLevel(19, 2)).toBe('ok');
  });
});

describe('knowledgeCategoryCoverageService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    service.clearCache();
    prismaMock.competencyCategory.findMany.mockResolvedValue(CATEGORIES.filter((c) => c.isActive));
    prismaMock.ticket.groupBy.mockResolvedValue(TICKETS);
    prismaMock.knowledgeArticle.groupBy.mockResolvedValue(ARTICLES);
  });

  test('reads the workspace tree, 90 days of tickets (no noise/spam/deleted) and published articles only', async () => {
    const now = new Date('2026-12-18T20:00:00Z');
    const data = await service.coverage(7, { now });
    expect(prismaMock.competencyCategory.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { workspaceId: 7, isActive: true } }));
    const tw = prismaMock.ticket.groupBy.mock.calls[0][0].where;
    expect(tw).toMatchObject({ workspaceId: 7, isNoise: false, status: { notIn: ['Deleted', 'Spam'] } });
    expect(tw.createdAt.gte.toISOString()).toBe(new Date(now.getTime() - COVERAGE_DAYS * 86400e3).toISOString());
    expect(prismaMock.knowledgeArticle.groupBy.mock.calls[0][0].where).toMatchObject({ workspaceId: 7, status: 'published' });
    expect(data.days).toBe(90);
    expect(data.totals).toEqual({ tickets: 60, articles: 5, gaps: 3 });
  });

  test('cached until refresh', async () => {
    await service.coverage(7);
    const again = await service.coverage(7);
    expect(again.cached).toBe(true);
    expect(prismaMock.ticket.groupBy).toHaveBeenCalledTimes(1);
    await service.coverage(7, { refresh: true });
    expect(prismaMock.ticket.groupBy).toHaveBeenCalledTimes(2);
  });

  test('a failing read gives an empty list, never an error', async () => {
    prismaMock.ticket.groupBy.mockRejectedValue(new Error('db down'));
    prismaMock.competencyCategory.findMany.mockRejectedValue(new Error('db down'));
    const data = await service.coverage(7, { refresh: true });
    expect(data.categories).toEqual([]);
    expect(data.totals.tickets).toBe(0);
  });
});
