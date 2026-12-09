import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * Knowledge search for the results page: from=search only records a miss on
 * commit, an area that is off returns nothing, the library is unchanged, and
 * the query embedding is cached per workspace + text.
 */
const prismaMock = {
  workspaceAccess: { findUnique: jest.fn() },
  knowledgeArticle: { findMany: jest.fn(async () => []), count: jest.fn(), findFirst: jest.fn() },
  $queryRaw: jest.fn(async () => []),
};
const signalsMock = { record: jest.fn(async () => ({})), stats: jest.fn(async () => new Map()) };
const embedQueryTexts = jest.fn(async () => [[0.1, 0.2]]);
let embeddingOn = true;
const getSearchSettings = jest.fn(async () => ({ areas: { knowledge: true }, defaultHistory: 'all' }));

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/knowledgeSignals.js', () => ({ default: signalsMock }));
jest.unstable_mockModule('../src/services/searchSettingsService.js', () => ({ getSearchSettings }));
jest.unstable_mockModule('../src/services/ticketEmbeddingService.js', () => ({
  isEmbeddingConfigured: () => embeddingOn,
  embedQueryTexts,
  cosineSimilarity: () => 0,
  nearestVerifiedSolutions: jest.fn(async () => ({ cosById: new Map(), topIds: [] })),
  solutionContentOf: () => '', solutionHashOf: () => 'h', EMBEDDING_MODEL: 'text-embedding-3-small',
}));

const { default: router } = await import('../src/routes/knowledge.routes.js');

function app(workspaceId = 1) {
  const a = express();
  a.use((req, _res, next) => { req.session = { user: { email: 'viewer@example.com', role: 'user' } }; req.workspaceId = workspaceId; next(); });
  a.use('/api/knowledge', router);
  // eslint-disable-next-line no-unused-vars
  a.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ success: false, message: err.message }));
  return a;
}
const flush = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
  jest.clearAllMocks();
  embeddingOn = true;
  prismaMock.knowledgeArticle.findMany.mockResolvedValue([]);
  getSearchSettings.mockResolvedValue({ areas: { knowledge: true }, defaultHistory: 'all' });
  embedQueryTexts.mockResolvedValue([[0.1, 0.2]]);
});

describe('GET /api/knowledge/search for the page', () => {
  test('no miss recorded while typing', async () => {
    const res = await request(app()).get('/api/knowledge/search?q=printer%20toner&from=search');
    expect(res.status).toBe(200);
    await flush();
    expect(signalsMock.record).not.toHaveBeenCalled();
  });

  test('miss recorded on commit tagged search', async () => {
    await request(app()).get('/api/knowledge/search?q=printer%20toner&from=search&commit=1');
    await flush();
    expect(signalsMock.record).toHaveBeenCalledTimes(1);
    expect(signalsMock.record.mock.calls[0][1]).toMatchObject({ kind: 'search_miss', meta: { from: 'search' } });
  });

  test('commit alone, or from other than search, is ignored', async () => {
    await request(app()).get('/api/knowledge/search?q=printer%20toner&from=other&commit=1');
    await flush();
    expect(signalsMock.record.mock.calls[0][1].meta).toEqual({ from: 'library' });
  });

  test('library behaviour unchanged', async () => {
    await request(app()).get('/api/knowledge/search?q=printer%20toner');
    await flush();
    expect(signalsMock.record).toHaveBeenCalledTimes(1);
    expect(signalsMock.record.mock.calls[0][1]).toMatchObject({ kind: 'search_miss', meta: { from: 'library' } });
    expect(getSearchSettings).not.toHaveBeenCalled();
  });

  test('area off returns empty', async () => {
    getSearchSettings.mockResolvedValue({ areas: { knowledge: false }, defaultHistory: 'all' });
    prismaMock.knowledgeArticle.findMany.mockClear();
    const res = await request(app()).get('/api/knowledge/search?q=printer%20toner&from=search&commit=1');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    await flush();
    expect(prismaMock.knowledgeArticle.findMany).not.toHaveBeenCalled();
    expect(signalsMock.record).not.toHaveBeenCalled();
  });

  test('second identical query does not embed again', async () => {
    await request(app(11)).get('/api/knowledge/search?q=cache%20me%20once');
    await request(app(11)).get('/api/knowledge/search?q=cache%20me%20once');
    expect(embedQueryTexts).toHaveBeenCalledTimes(1);
    // another workspace is a separate entry
    await request(app(12)).get('/api/knowledge/search?q=cache%20me%20once');
    expect(embedQueryTexts).toHaveBeenCalledTimes(2);
  });

  test('a failed embedding is not cached', async () => {
    embedQueryTexts.mockResolvedValueOnce(null);
    await request(app(21)).get('/api/knowledge/search?q=never%20cache%20null');
    await request(app(21)).get('/api/knowledge/search?q=never%20cache%20null');
    expect(embedQueryTexts).toHaveBeenCalledTimes(2);
  });
});
