import { jest } from '@jest/globals';

/**
 * Perf Phase 2D review: the 10-minute related-tickets cache is dropped by the
 * writes that change what "related" means — links, parent/child (and merges
 * and requester changes, which clear it whole).
 */

const prismaMock = {
  ticket: { findFirst: jest.fn(), findMany: jest.fn() },
  ticketLink: { findUnique: jest.fn(), upsert: jest.fn(), findFirst: jest.fn(), delete: jest.fn(), findMany: jest.fn() },
  assignmentPipelineRun: { updateMany: jest.fn() },
};
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: jest.fn().mockResolvedValue({}) } }));
jest.unstable_mockModule('../src/services/fsModeService.js', () => ({ fsGate: jest.fn().mockResolvedValue(false) }));
jest.unstable_mockModule('../src/services/webhookDispatchService.js', () => ({ dispatchWebhookEvent: jest.fn() }));
jest.unstable_mockModule('../src/services/ticketRollUpService.js', () => ({ default: { recompute: jest.fn(), recomputeForParents: jest.fn() } }));

const { readRelated, writeRelated, invalidateRelatedTicketsCache } = await import('../src/services/relatedTicketsCache.js');
const { default: ticketLinkService } = await import('../src/services/ticketLinkService.js');

const T = (id) => ({ id, workspaceId: 5, origin: 'ticketpulse', status: 'Open', nativeNumber: id, freshserviceTicketId: null, subject: `T${id}` });
const fill = (...ids) => { for (const id of ids) writeRelated(`5:${id}`, { id }, 600_000); };
const cached = (id) => Boolean(readRelated(`5:${id}`));

beforeEach(() => {
  jest.clearAllMocks();
  invalidateRelatedTicketsCache();
  prismaMock.ticket.findFirst.mockImplementation(async ({ where }) => T(where.id));
  prismaMock.ticket.findMany.mockResolvedValue([T(1), T(2)]);
  prismaMock.ticketLink.delete.mockResolvedValue({});
});

describe('relatedTicketsCache', () => {
  test('per ticket, any workspace; nothing / null clears all', () => {
    fill(1, 2, 3);
    writeRelated('6:1', { id: 1 }, 600_000);
    invalidateRelatedTicketsCache(1);
    expect(cached(1)).toBe(false);
    expect(readRelated('6:1')).toBeNull();
    expect(cached(2)).toBe(true);
    invalidateRelatedTicketsCache([2], 99);
    expect(cached(2)).toBe(false);
    expect(cached(3)).toBe(true);
    invalidateRelatedTicketsCache(null);
    expect(cached(3)).toBe(false);
  });

  test('an expired entry reads as a miss', () => {
    writeRelated('5:9', { id: 9 }, -1);
    expect(readRelated('5:9')).toBeNull();
  });
});

describe('ticketLinkService drops both tickets\' answers', () => {
  test('link and unlink', async () => {
    fill(1, 2, 3);
    prismaMock.ticketLink.findUnique.mockResolvedValue(null);
    prismaMock.ticketLink.upsert.mockResolvedValue({ id: 70 });
    await ticketLinkService.link(1, 5, { relatedTicketId: 2, kind: 'related_to' }, { email: 'a@example.com' });
    expect([cached(1), cached(2), cached(3)]).toEqual([false, false, true]);

    fill(1, 2);
    prismaMock.ticketLink.findFirst.mockResolvedValue({ id: 70, ticketId: 1, relatedTicketId: 2, kind: 'related_to' });
    await ticketLinkService.unlink(1, 5, 70, null);
    expect([cached(1), cached(2), cached(3)]).toEqual([false, false, true]);
  });

  test('remove parent', async () => {
    fill(1, 2, 3);
    prismaMock.ticketLink.findFirst.mockResolvedValue({ id: 71, ticketId: 2, relatedTicketId: 1, kind: 'parent_of', createdBy: 'a@example.com' });
    await ticketLinkService.removeParent(1, 5, null);
    expect([cached(1), cached(2), cached(3)]).toEqual([false, false, true]);
  });

  test('not a duplicate', async () => {
    fill(1, 4, 3);
    prismaMock.ticketLink.findMany.mockResolvedValue([{ id: 72, relatedTicketId: 4, relatedTicket: T(4) }]);
    prismaMock.assignmentPipelineRun.updateMany.mockResolvedValue({ count: 0 });
    await ticketLinkService.notDuplicate(1, 5, null).catch(() => null); // the note/reopen tail needs ticketService; the drop happens first
    expect([cached(1), cached(4), cached(3)]).toEqual([false, false, true]);
  });
});
