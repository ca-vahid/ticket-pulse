import { jest } from '@jest/globals';

/**
 * In-app text search matches every typed word in the subject, in any order
 * (opt-in `qWords: true`). The public API never sets it.
 */
const prismaMock = {
  workspace: { findUnique: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  customFieldDefinition: { findMany: jest.fn().mockResolvedValue([]) },
  ticket: { count: jest.fn(), findMany: jest.fn(), groupBy: jest.fn() },
  ticketLink: { findMany: jest.fn() },
  ticketStatusDefinition: { findMany: jest.fn().mockResolvedValue([]) },
  $queryRaw: jest.fn(),
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({ default: { evaluate: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketThreadRepository.js', () => ({ default: { listForTicket: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({
  default: { emitTicketEvent: jest.fn(), emitTicketLifecycleNotifications: jest.fn() },
}));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: { findByEmail: jest.fn(), createNative: jest.fn() } }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({ default: { sendEmail: jest.fn() } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/services/assignmentPipelineService.js', () => ({ default: { runPipeline: jest.fn() } }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: { getUserProfile: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({
  default: {
    enqueueTicketCreate: jest.fn(), enqueueFieldSync: jest.fn(), enqueueThreadEntry: jest.fn(),
    reconcileTicket: jest.fn(), getClient: jest.fn(), getInteractiveClient: jest.fn(),
  },
}));
jest.unstable_mockModule('../src/services/ticketMergeService.js', () => ({ default: { mergedInto: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/scheduledTicketService.js', () => ({ default: {} }));

const { default: ticketService } = await import('../src/services/ticketService.js');

beforeEach(() => {
  prismaMock.workspace.findUnique.mockResolvedValue({ id: 7, defaultTimezone: 'America/Vancouver' });
});

const sub = (word) => ({ subject: { contains: word, mode: 'insensitive' } });
// The q clause is the last AND entry: { OR: [subject, requester…, refs…] }.
const qOr = (where) => where.AND.at(-1).OR;

describe('qWords: all-words subject match', () => {
  test('matches all words in any order', async () => {
    const where = await ticketService.buildListWhere(7, { q: 'email not working', qWords: true });
    expect(qOr(where)[0]).toEqual({ AND: [sub('email'), sub('not'), sub('working')] });
  });

  test('single word unchanged', async () => {
    const plain = await ticketService.buildListWhere(7, { q: 'vpn' });
    const words = await ticketService.buildListWhere(7, { q: 'vpn', qWords: true });
    expect(qOr(words)[0]).toEqual(sub('vpn'));
    expect(words).toEqual(plain);
  });

  test('requester name/email clauses still use the whole q', async () => {
    const where = await ticketService.buildListWhere(7, { q: 'alex kim', qWords: true });
    const text = JSON.stringify(qOr(where));
    expect(text).toContain(JSON.stringify({ requester: { is: { name: { contains: 'alex kim', mode: 'insensitive' } } } }));
    expect(text).toContain(JSON.stringify({ requester: { is: { email: { contains: 'alex kim', mode: 'insensitive' } } } }));
  });

  test('v1 path keeps whole-string contains (no qWords)', async () => {
    const where = await ticketService.buildListWhere(7, { q: 'email not working' });
    expect(qOr(where)[0]).toEqual(sub('email not working'));
  });

  test('qWords only works as a real boolean (a URL string changes nothing)', async () => {
    const where = await ticketService.buildListWhere(7, { q: 'email not working', qWords: 'true' });
    expect(qOr(where)[0]).toEqual(sub('email not working'));
  });

  test('treats % and _ literally (raw word handed to Prisma contains, no raw SQL)', async () => {
    const where = await ticketService.buildListWhere(7, { q: '100% a_b', qWords: true });
    expect(qOr(where)[0]).toEqual({ AND: [sub('100%'), sub('a_b')] });
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
  });

  test('drops empty words from punctuation-only tokens, trims punctuation', async () => {
    const where = await ticketService.buildListWhere(7, { q: '"vpn," ... (down)? -', qWords: true });
    expect(qOr(where)[0]).toEqual({ AND: [sub('vpn'), sub('down'), sub('-')] });
  });

  test('a query of only punctuation falls back to the whole string', async () => {
    const where = await ticketService.buildListWhere(7, { q: '?!', qWords: true });
    expect(qOr(where)[0]).toEqual(sub('?!'));
  });

  test('dedupes words case-insensitively and caps at 8', async () => {
    const dup = await ticketService.buildListWhere(7, { q: 'VPN vpn Vpn down', qWords: true });
    expect(qOr(dup)[0]).toEqual({ AND: [sub('VPN'), sub('down')] });
    const many = await ticketService.buildListWhere(7, { q: 'a b c d e f g h i j', qWords: true });
    expect(qOr(many)[0].AND).toHaveLength(8);
  });

  test('facet counts use the same word matching as the rows', async () => {
    prismaMock.ticket.groupBy.mockResolvedValue([]);
    await ticketService._listFacets(7, { q: 'email not working', qWords: true, facets: 'priority' });
    const call = prismaMock.ticket.groupBy.mock.calls.at(-1)[0];
    expect(JSON.stringify(call.where)).toContain(JSON.stringify({ AND: [sub('email'), sub('not'), sub('working')] }));
  });
});
