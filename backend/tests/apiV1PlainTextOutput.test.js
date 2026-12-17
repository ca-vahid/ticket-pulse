import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * 4.4.81: /api/v1 plain-text fields are plain text even when the stored value
 * holds real HTML tags — a thread entry's `body`, the ticket `description`, the
 * search `snippet` — and a note sent with the same HTML in `body` and
 * `bodyHtml` reaches the writer as HTML only. Invented data only.
 */
const ticketServiceMock = { getTicket: jest.fn(), addPrivateNote: jest.fn(), addReply: jest.fn() };
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/middleware/apiKeyAuth.js', () => ({
  requireApiKey: () => (req, _res, next) => {
    req.workspaceId = 5;
    req.apiKey = { name: 'Example Integration', keyPrefix: 'tp_test_x', mode: 'live', scopes: ['*'], oauthClientId: null };
    next();
  },
  apiRequestContext: (_req, _res, next) => next(),
  clientIp: () => '127.0.0.1',
}));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: ticketServiceMock }));
jest.unstable_mockModule('../src/services/technicianRepository.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/groupRepository.js', () => ({ default: { listForWorkspace: jest.fn() } }));
jest.unstable_mockModule('../src/services/oauthClientService.js', () => ({ verifyClientCredentials: jest.fn(), issueAccessToken: jest.fn() }));
jest.unstable_mockModule('../src/services/apiRateLimitService.js', () => ({ default: { hit: jest.fn().mockResolvedValue({ allowed: true, reset: 0 }) } }));
jest.unstable_mockModule('../src/middleware/apiIdempotency.js', () => ({ withIdempotency: (_req, _res, next) => next() }));
jest.unstable_mockModule('../src/services/ticketLinkService.js', () => ({
  default: { relationsSummary: jest.fn().mockResolvedValue({ mergedInto: null, parent: null, childCount: 0 }) },
}));

const { default: apiV1Routes, searchSnippet, textWithPictures, threadBodyFromApi } = await import('../src/routes/apiV1.routes.js');

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiV1Routes);
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => res.status(err.statusCode || err.status || 500).json({ success: false, message: err.message }));
  return app;
}

const NOTE_HTML = '<p>Hello <b>team</b></p><ul><li>one</li></ul>';
const NOTE_TEXT = 'Hello team\n\none';
const entry = (over) => ({
  id: 1, eventType: 'note', actorName: 'Pat Example', authorType: 'agent', isPrivate: false, bodyHtml: null, bodyText: null, content: null, occurredAt: '2026-12-01T17:00:00.000Z', ...over,
});
const TICKET = {
  id: 501, workspaceId: 5, origin: 'ticketpulse', nativeNumber: 77, subject: 'Desk phone', status: 'Open', priority: 2,
  requester: { name: 'Example Requester', email: 'requester@example.com' }, ccEmails: [], customFields: {},
  description: '<div>Printer on floor 3 is jammed</div>', descriptionText: '<div>Printer on floor 3 is jammed</div>',
  thread: [
    // An app note stored before 4.4.81: the same HTML in all three columns.
    entry({ id: 1, bodyHtml: NOTE_HTML, bodyText: NOTE_HTML, content: NOTE_HTML }),
    // HTML in the text column, no HTML column.
    entry({ id: 2, bodyText: NOTE_HTML, content: NOTE_HTML }),
    entry({ id: 3, bodyText: 'disk a < b, load > 4', content: 'disk a < b, load > 4' }),
    entry({ id: 4, bodyText: 'See [Image: screen-1.png]', content: 'See [Image: screen-1.png]' }),
    // Review of #815: text that mentions a tag, typed as plain text.
    entry({ id: 5, bodyText: 'Please use <b> for bold\nThanks', content: 'Please use <b> for bold\nThanks' }),
    // ...and with an HTML companion that says the brackets are text.
    entry({ id: 6, bodyHtml: '<p>use &lt;p&gt; for paragraphs</p>', bodyText: '<p> for paragraphs, use <p>', content: null }),
  ],
};

beforeEach(() => {
  jest.clearAllMocks();
  ticketServiceMock.getTicket.mockResolvedValue(TICKET);
  ticketServiceMock.addPrivateNote.mockResolvedValue({ entry: { id: 9001, actorName: 'Example Integration' } });
});

describe('GET /api/v1/tickets/:id/conversations', () => {
  test('a body stored with HTML tags is plain text; plain bodies and [Image: …] markers are as stored', async () => {
    const res = await request(buildApp()).get('/api/v1/tickets/501/conversations').expect(200);
    const body = Object.fromEntries(res.body.data.map((e) => [e.id, e.body]));
    expect(body[1]).toBe(NOTE_TEXT);
    expect(body[2]).toBe(NOTE_TEXT);
    expect(body[3]).toBe('disk a < b, load > 4');
    expect(body[4]).toBe('See [Image: screen-1.png]');
    expect(body[5]).toBe('Please use <b> for bold\nThanks');
    expect(body[6]).toBe('<p> for paragraphs, use <p>');
  });
});

describe('GET /api/v1/tickets/:id', () => {
  test('description and conversation bodies are plain text', async () => {
    const res = await request(buildApp()).get('/api/v1/tickets/501').expect(200);
    expect(res.body.data.description).toBe('Printer on floor 3 is jammed');
    expect(res.body.data.conversations[0].body).toBe(NOTE_TEXT);
  });
});

describe('helpers', () => {
  test('textWithPictures: picture markers still come from the HTML; stored HTML text is converted', () => {
    const html = '<p>Before</p><img data-tp-picture="12" alt="screen-1.png"><p>After</p>';
    expect(textWithPictures(html, 'Before After')).toBe('Before\n\n[Image: screen-1.png]\nAfter');
    expect(textWithPictures(null, NOTE_HTML)).toBe(NOTE_TEXT);
    expect(textWithPictures(null, null)).toBeNull();
  });

  test('searchSnippet reads stored markup as plain text, checked against the description HTML', () => {
    expect(searchSnippet('<div>Printer <b>jammed</b></div>', 'printer')).toBe('Printer jammed');
    expect(searchSnippet('<div>Printer jammed</div>', 'printer', 300, '<div>Printer jammed</div>')).toBe('Printer jammed');
    expect(searchSnippet('use <b> for bold', 'bold', 300, '<p>use &lt;b&gt; for bold</p>')).toBe('use <b> for bold');
    expect(searchSnippet('a < b', 'a')).toBe('a < b');
  });

  test('threadBodyFromApi: HTML in body next to bodyHtml is dropped so the writer derives the text', () => {
    expect(threadBodyFromApi(NOTE_HTML, NOTE_HTML)).toEqual({ bodyText: null, bodyHtml: NOTE_HTML });
    expect(threadBodyFromApi('a < b', '<p>a &lt; b</p>')).toEqual({ bodyText: 'a < b', bodyHtml: '<p>a &lt; b</p>' });
  });
});

describe('POST /api/v1/tickets/:id/notes', () => {
  test('the same HTML in body and bodyHtml reaches the writer as HTML only', async () => {
    await request(buildApp()).post('/api/v1/tickets/501/notes').send({ body: NOTE_HTML, bodyHtml: NOTE_HTML }).expect(201);
    expect(ticketServiceMock.addPrivateNote).toHaveBeenCalledWith(501, 5, expect.objectContaining({ bodyText: null, bodyHtml: NOTE_HTML }), expect.any(Object));
  });
});
