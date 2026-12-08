import { jest } from '@jest/globals';

/** Ticket embeddings (gap plan 2 P5.2): round-trip, dedupe, cosine ranking, backfill. */

const prismaMock = {
  ticket: { findFirst: jest.fn(), findMany: jest.fn() },
  ticketEmbedding: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    upsert: jest.fn().mockResolvedValue({}),
  },
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const {
  default: ticketEmbeddingService, cosineSimilarity, EMBEDDING_MODEL, embedTicketBatch, embedTicketBatchSkippingRefused, embeddingContentOf, embeddingHashOf, embeddingIsCurrent,
  embedQueryTexts, isEmbeddingSandbox,
} = await import('../src/services/ticketEmbeddingService.js');

const embedMock = jest.fn();
ticketEmbeddingService._setClient({ embeddings: { create: embedMock } });

const vec = (...v) => v;
const embedResponse = (...vectors) => ({
  data: vectors.map((embedding, index) => ({ index, embedding })),
});

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.ticketEmbedding.upsert.mockResolvedValue({});
});

describe('cosineSimilarity', () => {
  test('identical direction = 1, orthogonal = 0, mismatched dims = 0', () => {
    expect(cosineSimilarity([1, 0], [2, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 5])).toBeCloseTo(0);
    expect(cosineSimilarity([1, 0], [1, 0, 0])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
});

describe('upsertForTicket', () => {
  test('embeds subject+description and stores the vector', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ id: 7, subject: 'Printer jam', descriptionText: 'Paper stuck in tray 2' });
    prismaMock.ticketEmbedding.findUnique.mockResolvedValue(null);
    embedMock.mockResolvedValue(embedResponse(vec(0.1, 0.2, 0.3)));

    const result = await ticketEmbeddingService.upsertForTicket(7, 1);
    expect(result).toEqual({ ticketId: 7, dims: 3 });
    expect(embedMock.mock.calls[0][0].input[0]).toContain('Printer jam');
    const upsert = prismaMock.ticketEmbedding.upsert.mock.calls[0][0];
    expect(upsert.where).toEqual({ ticketId: 7 });
    expect(upsert.create.embedding).toEqual([0.1, 0.2, 0.3]);
    expect(upsert.create.model).toBe(EMBEDDING_MODEL);
    expect(upsert.create.contentHash).toMatch(/^[a-f0-9]{64}$/);
  });

  test('unchanged content hash short-circuits (no API call, no write)', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ id: 7, subject: 'Printer jam', descriptionText: 'Paper stuck in tray 2' });
    prismaMock.ticketEmbedding.findUnique.mockResolvedValue(null);
    embedMock.mockResolvedValue(embedResponse(vec(0.1, 0.2, 0.3)));
    await ticketEmbeddingService.upsertForTicket(7, 1);
    const storedHash = prismaMock.ticketEmbedding.upsert.mock.calls[0][0].create.contentHash;

    jest.clearAllMocks();
    prismaMock.ticket.findFirst.mockResolvedValue({ id: 7, subject: 'Printer jam', descriptionText: 'Paper stuck in tray 2' });
    prismaMock.ticketEmbedding.findUnique.mockResolvedValue({ contentHash: storedHash, model: EMBEDDING_MODEL });
    const result = await ticketEmbeddingService.upsertForTicket(7, 1);
    expect(result).toBeNull();
    expect(embedMock).not.toHaveBeenCalled();
    expect(prismaMock.ticketEmbedding.upsert).not.toHaveBeenCalled();
  });

  test('a ticket with no text is skipped', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ id: 7, subject: null, descriptionText: '' });
    const result = await ticketEmbeddingService.upsertForTicket(7, 1);
    expect(result).toBeNull();
    expect(embedMock).not.toHaveBeenCalled();
  });
});

describe('similarByContent', () => {
  test('ranks candidates by cosine, filters below minScore, respects limit', async () => {
    prismaMock.ticketEmbedding.findUnique.mockResolvedValue({ embedding: vec(1, 0), workspaceId: 1 });
    prismaMock.ticketEmbedding.findMany.mockResolvedValue([
      { ticketId: 11, embedding: vec(0.9, 0.1) },   // very similar
      { ticketId: 12, embedding: vec(0, 1) },       // orthogonal — below minScore
      { ticketId: 13, embedding: vec(0.7, 0.4) },   // similar
    ]);
    const result = await ticketEmbeddingService.similarByContent(7, 1, { limit: 5, minScore: 0.5 });
    expect(result.map((r) => r.ticketId)).toEqual([11, 13]);
    expect(result[0].score).toBeGreaterThan(result[1].score);
    // workspace scoping in the candidate query
    const where = prismaMock.ticketEmbedding.findMany.mock.calls[0][0].where;
    expect(where.workspaceId).toBe(1);
    expect(where.ticketId).toEqual({ not: 7 });
  });

  // Perf Phase 2D: the ticket page never waits on the embedding API.
  test("embedMissing 'later': no embedding yet → queued, answered at once without similarity", async () => {
    prismaMock.ticketEmbedding.findUnique.mockResolvedValue(null);
    prismaMock.ticket.findFirst.mockResolvedValue({ id: 8, subject: 'VPN drops', descriptionText: 'Every hour' });
    let release;
    embedMock.mockImplementation(() => new Promise((resolve) => { release = () => resolve(embedResponse(vec(1, 0))); }));

    const result = await ticketEmbeddingService.similarByContent(8, 1, { embedMissing: 'later' });
    expect(result).toHaveLength(0);
    expect(result.pending).toBe(true);
    expect(prismaMock.ticketEmbedding.findMany).not.toHaveBeenCalled();
    // The same ticket asked again while it waits is queued once.
    expect(ticketEmbeddingService.queueEmbedding(8, 1)).toBe(false);

    // The queue drains off the request: the API call happens after the answer went out.
    for (let i = 0; i < 20 && !release; i += 1) await new Promise((r) => setImmediate(r));
    expect(embedMock).toHaveBeenCalledTimes(1);
    release();
    for (let i = 0; i < 20 && !prismaMock.ticketEmbedding.upsert.mock.calls.length; i += 1) await new Promise((r) => setImmediate(r));
    expect(prismaMock.ticketEmbedding.upsert.mock.calls[0][0].where).toEqual({ ticketId: 8 });
  });

  test("the default ('now', background callers) still embeds first", async () => {
    prismaMock.ticketEmbedding.findUnique.mockResolvedValueOnce(null).mockResolvedValue({ embedding: vec(1, 0), workspaceId: 1 });
    prismaMock.ticket.findFirst.mockResolvedValue({ id: 9, subject: 'Printer', descriptionText: 'jam' });
    embedMock.mockResolvedValue(embedResponse(vec(1, 0)));
    prismaMock.ticketEmbedding.findMany.mockResolvedValue([{ ticketId: 11, embedding: vec(1, 0) }]);
    const result = await ticketEmbeddingService.similarByContent(9, 1);
    expect(embedMock).toHaveBeenCalledTimes(1);
    expect(result.map((r) => r.ticketId)).toEqual([11]);
  });

  test('a cross-workspace embedding row is never used', async () => {
    prismaMock.ticketEmbedding.findUnique.mockResolvedValue({ embedding: vec(1, 0), workspaceId: 2 });
    const result = await ticketEmbeddingService.similarByContent(7, 1);
    expect(result).toEqual([]);
    expect(prismaMock.ticketEmbedding.findMany).not.toHaveBeenCalled();
  });
});

describe('backfillWorkspace', () => {
  test('embeds missing tickets in one batched API call', async () => {
    prismaMock.ticket.findMany.mockResolvedValue([
      { id: 21, subject: 'A', descriptionText: 'aaa' },
      { id: 22, subject: 'B', descriptionText: 'bbb' },
      { id: 23, subject: null, descriptionText: null }, // no text — dropped
    ]);
    embedMock.mockResolvedValue(embedResponse(vec(1, 0), vec(0, 1)));

    const result = await ticketEmbeddingService.backfillWorkspace(1);
    expect(result).toEqual({ embedded: 2, scanned: 3 });
    expect(embedMock).toHaveBeenCalledTimes(1);
    expect(embedMock.mock.calls[0][0].input).toHaveLength(2);
    expect(prismaMock.ticketEmbedding.upsert).toHaveBeenCalledTimes(2);
    // only tickets without an embedding row are scanned
    expect(prismaMock.ticket.findMany.mock.calls[0][0].where.embedding).toBeNull();
  });

  // Semantic search (8 Dec 2026): all history, newest first, never a sandbox.
  test('any age by default, newest first, no Deleted/Spam, no text-less tickets; sandboxes skipped', async () => {
    prismaMock.ticket.findMany.mockResolvedValue([]);
    await ticketEmbeddingService.backfillWorkspace(2);
    const args = prismaMock.ticket.findMany.mock.calls[0][0];
    expect(args.where.createdAt).toBeUndefined();
    expect(args.where.status).toEqual({ notIn: ['Deleted', 'Spam'] });
    expect(args.where.NOT).toEqual({ AND: [{ OR: [{ subject: null }, { subject: '' }] }, { OR: [{ descriptionText: null }, { descriptionText: '' }] }] });
    expect(args.orderBy).toEqual({ createdAt: 'desc' });
    expect(args.take).toBe(2000);

    jest.clearAllMocks();
    expect(await ticketEmbeddingService.backfillWorkspace(6)).toEqual({ embedded: 0, skipped: 'sandbox' });
    expect(prismaMock.ticket.findMany).not.toHaveBeenCalled();
  });
});

describe('semantic search helpers (8 Dec 2026)', () => {
  test('content/hash/current: same model + same text = current; edited text or another model = not', () => {
    const content = embeddingContentOf({ subject: 'Printer jam', descriptionText: 'Tray 2' });
    expect(content).toBe('Printer jam\nTray 2');
    expect(embeddingIsCurrent({ model: EMBEDDING_MODEL, contentHash: embeddingHashOf(content) }, content)).toBe(true);
    expect(embeddingIsCurrent({ model: EMBEDDING_MODEL, contentHash: embeddingHashOf(content) }, 'Printer jam\nTray 3')).toBe(false);
    expect(embeddingIsCurrent({ model: 'text-embedding-ada-002', contentHash: embeddingHashOf(content) }, content)).toBe(false);
    expect(embeddingIsCurrent(null, content)).toBe(false);
    expect(isEmbeddingSandbox(7)).toBe(true);
    expect(isEmbeddingSandbox(1)).toBe(false);
  });

  test('embedTicketBatch: ONE request for the batch, a row per ticket (hash + model), text-less skipped, usage tokens returned', async () => {
    embedMock.mockResolvedValue({ ...embedResponse(vec(1, 0), vec(0, 1)), usage: { prompt_tokens: 42, total_tokens: 42 } });
    const out = await embedTicketBatch([
      { id: 31, workspaceId: 2, subject: 'Invoice stuck', descriptionText: 'Approval pending' },
      { id: 32, workspaceId: 2, subject: '', descriptionText: null },
      { id: 33, workspaceId: 2, subject: 'Vendor setup', descriptionText: null },
    ]);
    expect(out).toEqual({ embedded: 2, skippedEmpty: 1, skippedGone: 0, tokens: 42 });
    expect(embedMock).toHaveBeenCalledTimes(1);
    expect(embedMock.mock.calls[0][0].input).toEqual(['Invoice stuck\nApproval pending', 'Vendor setup']);
    expect(embedMock.mock.calls[0]).toHaveLength(1); // no request options unless asked
    const first = prismaMock.ticketEmbedding.upsert.mock.calls[0][0];
    expect(first.where).toEqual({ ticketId: 31 });
    expect(first.create).toMatchObject({ ticketId: 31, workspaceId: 2, embedding: [1, 0], model: EMBEDDING_MODEL, contentHash: embeddingHashOf('Invoice stuck\nApproval pending') });
  });

  test('embedTicketBatch skips a ticket deleted mid-run (P2003) and keeps going; other DB errors throw', async () => {
    embedMock.mockResolvedValue(embedResponse(vec(1, 0), vec(0, 1)));
    prismaMock.ticketEmbedding.upsert
      .mockRejectedValueOnce(Object.assign(new Error('Foreign key constraint failed'), { code: 'P2003' }))
      .mockResolvedValueOnce({});
    const out = await embedTicketBatch([
      { id: 71, workspaceId: 1, subject: 'Gone', descriptionText: 'deleted meanwhile' },
      { id: 72, workspaceId: 1, subject: 'Here', descriptionText: 'still here' },
    ]);
    expect(out).toMatchObject({ embedded: 1, skippedGone: 1 });

    embedMock.mockResolvedValue(embedResponse(vec(1, 0)));
    prismaMock.ticketEmbedding.upsert.mockRejectedValueOnce(Object.assign(new Error('connection lost'), { code: 'P1017' }));
    await expect(embedTicketBatch([{ id: 73, workspaceId: 1, subject: 'A', descriptionText: 'b' }])).rejects.toThrow('connection lost');
  });

  test('embedTicketBatchSkippingRefused: all refused = the request is wrong → throws', async () => {
    const bad = Object.assign(new Error('invalid model'), { status: 400 });
    const embed = jest.fn().mockRejectedValue(bad);
    await expect(embedTicketBatchSkippingRefused([{ id: 1 }, { id: 2 }], { embed })).rejects.toThrow('invalid model');
    expect(embed).toHaveBeenCalledTimes(3); // the batch, then each one
  });

  test('embedTicketBatch throws on an API error (the script retries or stops with a resume point)', async () => {
    embedMock.mockRejectedValue(Object.assign(new Error('Rate limit'), { status: 429 }));
    await expect(embedTicketBatch([{ id: 1, workspaceId: 1, subject: 'A', descriptionText: 'b' }])).rejects.toThrow('Rate limit');
    expect(prismaMock.ticketEmbedding.upsert).not.toHaveBeenCalled();
  });

  test('embedQueryTexts passes per-request options (timeout, no retries) only when given', async () => {
    embedMock.mockResolvedValue(embedResponse(vec(1, 0)));
    await embedQueryTexts(['vpn'], { timeout: 2500, maxRetries: 0 });
    expect(embedMock.mock.calls[0][1]).toEqual({ timeout: 2500, maxRetries: 0 });
  });

  test('sandbox tickets are never embedded or queued', async () => {
    expect(await ticketEmbeddingService.upsertForTicket(9, 6)).toBeNull();
    expect(ticketEmbeddingService.queueEmbedding(9, 7)).toBe(false);
    expect(prismaMock.ticket.findFirst).not.toHaveBeenCalled();
    expect(embedMock).not.toHaveBeenCalled();
  });
});

describe('refreshRecent (every 10 minutes)', () => {
  const now = new Date('2026-12-08T20:00:00Z');
  test('embeds tickets of the last 6 hours that are missing or edited; current ones are left alone', async () => {
    const current = embeddingContentOf({ subject: 'Monitor', descriptionText: 'flickers' });
    prismaMock.ticket.findMany.mockResolvedValue([
      { id: 41, subject: 'New laptop', descriptionText: 'for a new starter', embedding: null },
      { id: 42, subject: 'Monitor', descriptionText: 'flickers', embedding: { model: EMBEDDING_MODEL, contentHash: embeddingHashOf(current) } },
      { id: 43, subject: 'VPN', descriptionText: 'drops hourly (edited)', embedding: { model: EMBEDDING_MODEL, contentHash: embeddingHashOf('VPN\ndrops') } },
      { id: 44, subject: null, descriptionText: '', embedding: null },
    ]);
    embedMock.mockResolvedValue(embedResponse(vec(1, 0), vec(0, 1)));
    const out = await ticketEmbeddingService.refreshRecent(1, { now });
    expect(out).toEqual({ embedded: 2, scanned: 4 });
    const where = prismaMock.ticket.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ workspaceId: 1, createdAt: { gte: new Date('2026-12-08T14:00:00Z') }, status: { notIn: ['Deleted', 'Spam'] } });
    expect(embedMock).toHaveBeenCalledTimes(1);
    expect(prismaMock.ticketEmbedding.upsert.mock.calls.map((c) => c[0].where.ticketId)).toEqual([41, 43]);
  });

  test('also re-embeds OLDER FreshService-born tickets edited in the window, only when their text changed, within a cap', async () => {
    const unchanged = embeddingContentOf({ subject: 'Old printer', descriptionText: 'same text' });
    prismaMock.ticket.findMany
      .mockResolvedValueOnce([]) // nothing created in the window
      .mockResolvedValueOnce([
        { id: 51, subject: 'Old VPN ticket', descriptionText: 'description edited in FreshService', embedding: { model: EMBEDDING_MODEL, contentHash: embeddingHashOf('Old VPN ticket\nfirst text') } },
        { id: 52, subject: 'Old printer', descriptionText: 'same text', embedding: { model: EMBEDDING_MODEL, contentHash: embeddingHashOf(unchanged) } },
      ]);
    embedMock.mockResolvedValue(embedResponse(vec(1, 0)));
    const out = await ticketEmbeddingService.refreshRecent(1, { now, editedMax: 150 });
    expect(out).toEqual({ embedded: 1, scanned: 2 });
    const edited = prismaMock.ticket.findMany.mock.calls[1][0];
    expect(edited.where).toEqual({
      workspaceId: 1,
      freshserviceUpdatedAt: { gte: new Date('2026-12-08T14:00:00Z') },
      createdAt: { lt: new Date('2026-12-08T14:00:00Z') },
      status: { notIn: ['Deleted', 'Spam'] },
    });
    expect(edited.take).toBe(150);
    expect(edited.orderBy).toEqual({ freshserviceUpdatedAt: 'desc' });
    expect(prismaMock.ticketEmbedding.upsert.mock.calls.map((c) => c[0].where.ticketId)).toEqual([51]);
  });

  test('one ticket the API refuses (400) is skipped; the rest of the batch is still embedded', async () => {
    prismaMock.ticket.findMany
      .mockResolvedValueOnce([
        { id: 61, subject: 'Fine', descriptionText: 'short', embedding: null },
        { id: 62, subject: 'Huge pasted log', descriptionText: 'x', embedding: null },
        { id: 63, subject: 'Also fine', descriptionText: 'short', embedding: null },
      ])
      .mockResolvedValueOnce([]);
    const tooLong = Object.assign(new Error('maximum context length'), { status: 400 });
    embedMock.mockImplementation(async ({ input }) => {
      if (input.some((t) => t.startsWith('Huge'))) throw tooLong;
      return embedResponse(...input.map(() => vec(1, 0)));
    });
    const out = await ticketEmbeddingService.refreshRecent(1, { now });
    expect(out.embedded).toBe(2);
    expect(prismaMock.ticketEmbedding.upsert.mock.calls.map((c) => c[0].where.ticketId)).toEqual([61, 63]);
  });

  test('never throws; a sandbox is skipped', async () => {
    prismaMock.ticket.findMany.mockRejectedValue(new Error('db down'));
    expect(await ticketEmbeddingService.refreshRecent(1, { now })).toEqual({ embedded: 0, error: 'db down' });
    expect(await ticketEmbeddingService.refreshRecent(8, { now })).toEqual({ embedded: 0, skipped: 'sandbox' });
  });
});
