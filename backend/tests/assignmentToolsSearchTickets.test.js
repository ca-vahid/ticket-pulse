import { jest } from '@jest/globals';

/**
 * search_tickets (Dec 2026 perf work): a 12-month default window, an
 * index-friendly keyword (subject trigram ILIKE + full-text ids + category ids
 * resolved first, no description ILIKE or category join), and a capped count.
 * Invented data only.
 */
const prismaMock = {
  workspace: { findUnique: jest.fn() },
  ticket: { findMany: jest.fn() },
  competencyCategory: { findMany: jest.fn() },
  $queryRawUnsafe: jest.fn(),
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const {
  executeTool, TOOL_SCHEMAS, SEARCH_COUNT_CAP, SEARCH_FTS_LIMIT, hasPositiveSearchTerm,
} = await import('../src/services/assignmentTools.js');

const DAY = 24 * 60 * 60 * 1000;
const WS = 4;

const row = (id, over = {}) => ({
  id,
  freshserviceTicketId: BigInt(500000 + id),
  groupId: null,
  subject: `Printer jam on floor ${id}`,
  status: 'Closed',
  priority: 2,
  category: null,
  subCategory: null,
  ticketCategory: null,
  internalCategoryFit: null,
  internalSubcategoryFit: null,
  internalCategoryConfidence: null,
  internalCategoryRationale: null,
  taxonomyReviewNeeded: false,
  suggestedInternalCategoryName: null,
  suggestedInternalSubcategoryName: null,
  rejectionCount: 0,
  createdAt: new Date('2026-11-02T18:00:00Z'),
  resolvedAt: null,
  assignedTechId: 7,
  isSelfPicked: false,
  internalCategory: null,
  internalSubcategory: null,
  assignedTech: { id: 7, name: 'Sam Example' },
  requester: { name: 'Robin Vale', department: 'Finance' },
  ...over,
});

/** The list call has orderBy; the capped count call selects ids only. */
function mockTickets({ list = [], countRows = list.length } = {}) {
  prismaMock.ticket.findMany.mockImplementation(async (args) => {
    if (args.orderBy) return list;
    return Array.from({ length: Math.min(countRows, args.take) }, (_, i) => ({ id: i + 1 }));
  });
}
const listCall = () => prismaMock.ticket.findMany.mock.calls.find(([a]) => a.orderBy)[0];
const countCall = () => prismaMock.ticket.findMany.mock.calls.find(([a]) => !a.orderBy)[0];
const search = (input) => executeTool('search_tickets', input, { workspaceId: WS, ticketId: 1 });

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.workspace.findUnique.mockResolvedValue({ defaultTimezone: 'America/Vancouver' });
  prismaMock.competencyCategory.findMany.mockResolvedValue([]);
  prismaMock.$queryRawUnsafe.mockResolvedValue([]);
  mockTickets();
});

describe('search_tickets default window', () => {
  test('no dates: only the last 12 months, and the result says so', async () => {
    mockTickets({ list: [row(1)] });
    const out = await search({ assigned_tech_id: 7 });
    const gte = listCall().where.createdAt.gte;
    expect(Math.abs(Date.now() - gte.getTime() - 365 * DAY)).toBeLessThan(60 * 1000);
    expect(listCall().where.createdAt.lte).toBeUndefined();
    expect(countCall().where).toEqual(listCall().where);
    expect(out.searchWindow).toBe('last_12_months');
    expect(out.note).toMatch(/last 12 months/);
    expect(out.note).toMatch(/date_from/);
  });

  test('date_from widens it: no default window, searchWindow custom', async () => {
    const out = await search({ keyword: 'printer', date_from: '2019-01-01' });
    const { createdAt } = listCall().where;
    expect(createdAt.gte.getTime()).toBeLessThan(new Date('2019-01-02T00:00:00Z').getTime());
    expect(createdAt.gte.getTime()).toBeGreaterThan(new Date('2018-12-31T00:00:00Z').getTime());
    expect(out.searchWindow).toBe('custom');
    expect(out.note).not.toMatch(/last 12 months/);
  });

  test('date_to alone: no lower bound is added', async () => {
    await search({ date_to: '2025-06-30' });
    expect(listCall().where.createdAt.gte).toBeUndefined();
    expect(listCall().where.createdAt.lte).toBeInstanceOf(Date);
  });
});

describe('search_tickets keyword', () => {
  test('subject ILIKE + full-text ids + category ids; no description ILIKE, no category-name join', async () => {
    prismaMock.$queryRawUnsafe.mockResolvedValue([{ id: 31 }, { id: 30n }]);
    prismaMock.competencyCategory.findMany.mockResolvedValue([{ id: 900 }, { id: 901 }]);
    await search({ keyword: 'vpn' });

    const json = JSON.stringify(listCall().where);
    expect(json).not.toMatch(/descriptionText/);
    expect(json).not.toMatch(/"internalCategory":\{"name"/);
    expect(json).not.toMatch(/"internalSubcategory":\{"name"/);
    const or = listCall().where.AND[0].OR;
    expect(or).toEqual(expect.arrayContaining([
      { subject: { contains: 'vpn', mode: 'insensitive' } },
      { id: { in: [31, 30] } },
      { internalCategoryId: { in: [900, 901] } },
      { internalSubcategoryId: { in: [900, 901] } },
      { suggestedInternalCategoryName: { contains: 'vpn', mode: 'insensitive' } },
      { suggestedInternalSubcategoryName: { contains: 'vpn', mode: 'insensitive' } },
    ]));

    expect(prismaMock.competencyCategory.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { workspaceId: WS, name: { contains: 'vpn', mode: 'insensitive' } },
      select: { id: true },
    }));
  });

  test('the full-text query: tickets_fts_idx expression, workspace + window params, newest first, limited', async () => {
    await search({ keyword: 'shared drive' });
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledTimes(1);
    const [sql, ...params] = prismaMock.$queryRawUnsafe.mock.calls[0];
    expect(sql).toMatch(/AS MATERIALIZED/);
    expect(sql).toContain("to_tsvector('english', coalesce(t.subject, '') || ' ' || coalesce(t.description_text, ''))");
    expect(sql).toMatch(/@@ websearch_to_tsquery\('english', \$2\)/);
    expect(sql).toMatch(/t\.workspace_id = \$1/);
    expect(sql).toMatch(/t\.created_at >= \$3/);
    expect(sql).not.toMatch(/created_at <= /);
    expect(sql).toContain(`ORDER BY created_at DESC LIMIT ${SEARCH_FTS_LIMIT + 1}`);
    expect(sql).not.toContain('shared drive'); // the keyword is a parameter, never in the SQL text
    expect(params[0]).toBe(WS);
    expect(params[1]).toBe('shared drive');
    expect(params[2]).toBeInstanceOf(Date);
    expect(params).toHaveLength(3);
  });

  test('an explicit window is passed to the full-text query too', async () => {
    await search({ keyword: 'laptop', date_from: '2024-01-01', date_to: '2024-12-31' });
    const [sql, ...params] = prismaMock.$queryRawUnsafe.mock.calls[0];
    expect(sql).toMatch(/t\.created_at >= \$3 AND t\.created_at <= \$4/);
    expect(params).toHaveLength(4);
    expect(params[2]).toEqual(listCall().where.createdAt.gte);
    expect(params[3]).toEqual(listCall().where.createdAt.lte);
  });

  test('no full-text or category hits: those branches are left out, subject match stays', async () => {
    await search({ keyword: 'zzz' });
    const or = listCall().where.AND[0].OR;
    expect(or.some((c) => c.id)).toBe(false);
    expect(or.some((c) => c.internalCategoryId || c.internalSubcategoryId)).toBe(false);
    expect(or).toContainEqual({ subject: { contains: 'zzz', mode: 'insensitive' } });
  });

  test('the scalar filters are pushed into the full-text query (newest 500 that also pass them)', async () => {
    await search({
      keyword: 'laptop', status: 'closed', priority: 3, assigned_tech_id: 7, internal_category_id: 40,
      internal_subcategory_id: 41, sub_category: 'Hardware', taxonomy_review_needed: false,
    });
    const [sql, ...params] = prismaMock.$queryRawUnsafe.mock.calls[0];
    expect(sql).toContain('t.created_at >= $3');
    expect(sql).toContain('t.status = ANY($4)');
    expect(sql).toContain('t.priority = $5');
    expect(sql).toContain('t.assigned_tech_id = $6');
    expect(sql).toContain('t.internal_category_id = $7');
    expect(sql).toContain('t.internal_subcategory_id = $8');
    expect(sql).toContain('t.sub_category = $9');
    expect(sql).toContain('t.taxonomy_review_needed = $10');
    expect(params.slice(3)).toEqual([['closed', 'closed', 'Closed'], 3, 7, 40, 41, 'Hardware', false]);
  });

  test('full-text hits over the limit: only the newest 500 are used, totalCapped is set and the note says older ones may be missing', async () => {
    prismaMock.$queryRawUnsafe.mockResolvedValue(Array.from({ length: SEARCH_FTS_LIMIT + 1 }, (_, i) => ({ id: 1000 - i })));
    mockTickets({ list: [row(1)], countRows: 420 });
    const out = await search({ keyword: 'printer', limit: 1 });
    const idBranch = listCall().where.AND[0].OR.find((c) => c.id);
    expect(idBranch.id.in).toHaveLength(SEARCH_FTS_LIMIT);
    expect(out.totalCapped).toBe(true);
    expect(out.totalMatches).toBe(420);
    expect(out.note).toMatch(/at least 420/);
    expect(out.note).toMatch(/older description matches may be omitted/);
    expect(out.note).not.toMatch(/not by/);
  });

  test('with sort_by priority or resolved_at the note says the limit is by created date', async () => {
    prismaMock.$queryRawUnsafe.mockResolvedValue(Array.from({ length: SEARCH_FTS_LIMIT + 1 }, (_, i) => ({ id: 1000 - i })));
    mockTickets({ list: [row(1)], countRows: 600 });
    const byPriority = await search({ keyword: 'printer', sort_by: 'priority', limit: 1 });
    expect(byPriority.note).toMatch(/limit is by created date, not by priority/);
    expect(byPriority.note).toMatch(/more than 500/);
    const byResolved = await search({ keyword: 'printer', sort_by: 'resolved_at', limit: 1 });
    expect(byResolved.note).toMatch(/not by resolved date/);
  });

  test('a keyword of exclusions only skips the full-text query but keeps the subject match', async () => {
    await search({ keyword: '-printer' });
    expect(prismaMock.$queryRawUnsafe).not.toHaveBeenCalled();
    expect(listCall().where.AND[0].OR).toContainEqual({ subject: { contains: '-printer', mode: 'insensitive' } });
    await search({ keyword: '-"shared drive" or -toner' });
    expect(prismaMock.$queryRawUnsafe).not.toHaveBeenCalled();
    await search({ keyword: 'printer -toner' });
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledTimes(1);
  });

  test('hasPositiveSearchTerm', () => {
    expect(hasPositiveSearchTerm('vpn')).toBe(true);
    expect(hasPositiveSearchTerm('e-mail')).toBe(true);
    expect(hasPositiveSearchTerm('"shared drive"')).toBe(true);
    expect(hasPositiveSearchTerm('printer -toner')).toBe(true);
    expect(hasPositiveSearchTerm('-printer')).toBe(false);
    expect(hasPositiveSearchTerm('-printer or -toner')).toBe(false);
    expect(hasPositiveSearchTerm('-"shared drive"')).toBe(false);
    expect(hasPositiveSearchTerm(' - ')).toBe(false);
    expect(hasPositiveSearchTerm('')).toBe(false);
  });

  test('a failing full-text query falls back to the other matches', async () => {
    prismaMock.$queryRawUnsafe.mockRejectedValue(new Error('syntax error in tsquery'));
    mockTickets({ list: [row(2)] });
    const out = await search({ keyword: 'printer' });
    expect(out.returned).toBe(1);
  });
});

describe('search_tickets category-name filters resolve ids first', () => {
  test('internal_category_name / internal_subcategory_name become id filters', async () => {
    prismaMock.competencyCategory.findMany
      .mockResolvedValueOnce([{ id: 11 }])
      .mockResolvedValueOnce([{ id: 12 }, { id: 13 }]);
    await search({ internal_category_name: 'Hardware', internal_subcategory_name: 'Printers' });
    expect(listCall().where.AND).toEqual([
      { internalCategoryId: { in: [11] } },
      { internalSubcategoryId: { in: [12, 13] } },
    ]);
  });

  test('a name nothing matches finds nothing (empty id list), as the join did', async () => {
    await search({ internal_category_name: 'Nope' });
    expect(listCall().where.AND).toEqual([{ internalCategoryId: { in: [] } }]);
  });

  test('category: raw FS category or internal ids', async () => {
    prismaMock.competencyCategory.findMany.mockResolvedValue([{ id: 21 }]);
    await search({ category: 'Network' });
    expect(listCall().where.AND[0].OR).toEqual([
      { category: 'Network' },
      { ticketCategory: 'Network' },
      { internalCategoryId: { in: [21] } },
      { internalSubcategoryId: { in: [21] } },
    ]);
  });
});

describe('search_tickets capped count', () => {
  test('under the cap: the exact count, no totalCapped', async () => {
    mockTickets({ list: [row(1), row(2)], countRows: 40 });
    const out = await search({ keyword: 'printer', limit: 2 });
    expect(countCall()).toEqual({ where: listCall().where, select: { id: true }, take: SEARCH_COUNT_CAP + 1 });
    expect(out.totalMatches).toBe(40);
    expect(out.totalCapped).toBeUndefined();
    expect(out.note).toMatch(/Showing 2 of 40 total matches/);
  });

  test('over the cap: totalMatches is the cap and totalCapped is true', async () => {
    mockTickets({ list: [row(1)], countRows: 5000 });
    const out = await search({ keyword: 'printer', limit: 1 });
    expect(out.totalMatches).toBe(SEARCH_COUNT_CAP);
    expect(out.totalCapped).toBe(true);
    expect(out.note).toMatch(/Showing 1 of more than 500 total matches/);
  });

  test('the result shape is otherwise unchanged', async () => {
    mockTickets({ list: [row(1)] });
    const out = await search({});
    expect(Object.keys(out).sort()).toEqual(['note', 'returned', 'searchWindow', 'tickets', 'totalMatches']);
    expect(out.tickets[0]).toMatchObject({ id: 1, freshserviceTicketId: 500001, subject: 'Printer jam on floor 1', assignedTo: 'Sam Example', requester: 'Robin Vale' });
  });
});

describe('search_tickets schema', () => {
  test('the model is told about the default window, date_from and the cap', () => {
    const tool = TOOL_SCHEMAS.find((t) => t.name === 'search_tickets');
    expect(tool.description).toMatch(/LAST 12 MONTHS/);
    expect(tool.description).toMatch(/date_from/);
    expect(tool.description).toMatch(/totalCapped/);
    expect(tool.input_schema.properties.date_from.description).toMatch(/12 months/);
    expect(tool.input_schema.properties.keyword.description).toMatch(/whole words/);
  });
});
