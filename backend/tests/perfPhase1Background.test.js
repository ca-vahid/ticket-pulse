import { jest } from '@jest/globals';

/**
 * Perf plan Phase 1 (6 Dec 2026) — background-job and per-request query shapes:
 *  - requester linking only reads unlinked tickets (tickets_requester_unlinked_idx)
 *  - the CSAT pick keeps the tickets_csat_pending_idx shape
 *  - sync log stats aggregate in SQL; old logs are deleted in batches
 *  - the workspace access role is cached 30 s and cleared on grant/revoke
 */

const prismaMock = {
  $queryRaw: jest.fn(),
  $executeRaw: jest.fn(),
  ticket: { findMany: jest.fn() },
  syncLog: { groupBy: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn(), count: jest.fn() },
  workspaceAccess: { findUnique: jest.fn(), upsert: jest.fn(), delete: jest.fn() },
  technician: { findFirst: jest.fn(), updateMany: jest.fn() },
};
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const { default: requesterRepository } = await import('../src/services/requesterRepository.js');
const { default: ticketRepository } = await import('../src/services/ticketRepository.js');
const { default: syncLogRepository } = await import('../src/services/syncLogRepository.js');
const { default: workspaceRepository, invalidateAccessRoleCache } = await import('../src/services/workspaceRepository.js');
const { technicianAccessChanged } = await import('../src/services/accessCacheBus.js');

const sqlOf = (mockFn, i = 0) => mockFn.mock.calls[i][0].join('?').replace(/\s+/g, ' ');

beforeEach(() => {
  jest.clearAllMocks();
  invalidateAccessRoleCache();
});

describe('requester linking', () => {
  test('uncached requester ids are read from unlinked tickets only', async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ requester_freshservice_id: 9001n }]);
    await expect(requesterRepository.getUncachedRequesterIds()).resolves.toEqual([9001n]);
    const sql = sqlOf(prismaMock.$queryRaw);
    expect(sql).toMatch(/t\.requester_freshservice_id IS NOT NULL/);
    expect(sql).toMatch(/t\.requester_id IS NULL/);
  });

  test('the link update spells out both partial-index conditions', async () => {
    prismaMock.$executeRaw.mockResolvedValue(3);
    await expect(requesterRepository.linkTicketsToRequesters()).resolves.toBe(3);
    const sql = sqlOf(prismaMock.$executeRaw);
    expect(sql).toMatch(/t\.requester_id IS NULL/);
    expect(sql).toMatch(/t\.requester_freshservice_id IS NOT NULL/);
  });
});

test('CSAT pick: workspace + no response + checked-at NULLS FIRST, created_at DESC (the partial index order)', async () => {
  prismaMock.ticket.findMany.mockResolvedValue([]);
  await ticketRepository.getRecentClosedWithoutCSAT(new Date('2026-11-01T00:00:00Z'), 1, 30, 24);
  const args = prismaMock.ticket.findMany.mock.calls[0][0];
  expect(args.where.workspaceId).toBe(1);
  expect(args.where.csatResponseId).toBeNull();
  expect(args.orderBy).toEqual([{ csatCheckedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'desc' }]);
  expect(args.take).toBe(30);
  // 7 Dec 2026: recent in FreshService, never by updated_at (an imported old ticket is not a candidate).
  expect(args.where.OR).toEqual([
    { closedAt: { gte: new Date('2026-11-01T00:00:00Z') } },
    { resolvedAt: { gte: new Date('2026-11-01T00:00:00Z') } },
    { freshserviceUpdatedAt: { gte: new Date('2026-11-01T00:00:00Z') } },
  ]);
  expect(JSON.stringify(args.where)).not.toMatch(/"updatedAt"/);
});

describe('sync logs', () => {
  test('stats come from one grouped read; no rows are pulled into Node', async () => {
    prismaMock.syncLog.groupBy.mockResolvedValue([
      { status: 'completed', _count: { _all: 90 }, _sum: { recordsProcessed: 4500 } },
      { status: 'failed', _count: { _all: 8 }, _sum: { recordsProcessed: 0 } },
      { status: 'started', _count: { _all: 2 }, _sum: { recordsProcessed: null } },
    ]);
    const stats = await syncLogRepository.getStats(null, null, 1);
    expect(stats).toEqual({ total: 100, completed: 90, failed: 8, running: 2, totalRecordsProcessed: 4500, successRate: '90.00' });
    expect(prismaMock.syncLog.groupBy).toHaveBeenCalledWith({
      by: ['status'], where: { workspaceId: 1 }, _count: { _all: true }, _sum: { recordsProcessed: true },
    });
    expect(prismaMock.syncLog.findMany).not.toHaveBeenCalled();
    expect(prismaMock.syncLog.count).not.toHaveBeenCalled();
  });

  test('an empty table reads as zeros', async () => {
    prismaMock.syncLog.groupBy.mockResolvedValue([]);
    await expect(syncLogRepository.getStats()).resolves.toEqual({ total: 0, completed: 0, failed: 0, running: 0, totalRecordsProcessed: 0, successRate: '0.00' });
  });

  test('cleanOldLogs deletes rows older than the window in id batches until none are left', async () => {
    prismaMock.syncLog.groupBy.mockResolvedValue([]);
    prismaMock.syncLog.findMany
      .mockResolvedValueOnce([{ id: 1 }, { id: 2 }])
      .mockResolvedValueOnce([{ id: 3 }]);
    prismaMock.syncLog.deleteMany.mockImplementation(async ({ where }) => ({ count: where.id.in.length }));
    const before = Date.now();
    const deleted = await syncLogRepository.cleanOldLogs(30, { batchSize: 2, pauseMs: 0 });
    expect(deleted).toBe(3);
    expect(prismaMock.syncLog.findMany).toHaveBeenCalledTimes(2);
    const { where, take, select } = prismaMock.syncLog.findMany.mock.calls[0][0];
    expect(take).toBe(2);
    expect(select).toEqual({ id: true });
    const ageDays = (before - where.startedAt.lt.getTime()) / 86400e3;
    expect(ageDays).toBeGreaterThan(29.9);
    expect(ageDays).toBeLessThan(31.1);
    expect(prismaMock.syncLog.deleteMany.mock.calls.map(([a]) => a.where.id.in)).toEqual([[1, 2], [3]]);
  });

  test('cleanOldLogs stops at maxBatches (the next night finishes)', async () => {
    prismaMock.syncLog.groupBy.mockResolvedValue([]);
    prismaMock.syncLog.findMany.mockResolvedValue([{ id: 1 }, { id: 2 }]);
    prismaMock.syncLog.deleteMany.mockResolvedValue({ count: 2 });
    await expect(syncLogRepository.cleanOldLogs(30, { batchSize: 2, maxBatches: 3, pauseMs: 0 })).resolves.toBe(6);
    expect(prismaMock.syncLog.findMany).toHaveBeenCalledTimes(3);
  });

  test('cleanOldLogs never deletes the incremental-sync watermark or the newest row of any type per workspace', async () => {
    const mark = new Date('2026-10-01T12:00:00Z');
    prismaMock.syncLog.groupBy.mockImplementation(async (args) => (args.by.length === 2
      ? [{ workspaceId: 1, syncType: 'full', _max: { id: 900 } }, { workspaceId: 1, syncType: 'vacation-tracker', _max: { id: 850 } }, { workspaceId: 2, syncType: 'full', _max: { id: 40 } }]
      : [{ workspaceId: 1, _max: { completedAt: mark } }, { workspaceId: 2, _max: { completedAt: null } }]));
    prismaMock.syncLog.findMany
      .mockResolvedValueOnce([{ id: 880 }]) // the watermark row (an overlapping run finished last)
      .mockResolvedValueOnce([{ id: 3 }]);
    prismaMock.syncLog.deleteMany.mockResolvedValue({ count: 1 });
    await syncLogRepository.cleanOldLogs(30, { batchSize: 10, pauseMs: 0 });

    const watermarkRead = prismaMock.syncLog.findMany.mock.calls[0][0];
    expect(watermarkRead.where).toEqual({ status: 'completed', syncType: 'full', OR: [{ workspaceId: 1, completedAt: mark }] });
    const batchRead = prismaMock.syncLog.findMany.mock.calls[1][0];
    expect(batchRead.where.id.notIn.sort((a, b) => a - b)).toEqual([40, 850, 880, 900]);
  });
});

describe('workspace access role cache', () => {
  afterEach(() => { workspaceRepository.accessRoleCacheTtlMs = undefined; });

  test('one read per (email, workspace) inside 30 s, case-insensitive email', async () => {
    workspaceRepository.accessRoleCacheTtlMs = 30_000;
    prismaMock.workspaceAccess.findUnique.mockResolvedValue({ role: 'admin' });
    await expect(workspaceRepository.getAccessRole('Dana@Example.com', 1)).resolves.toBe('admin');
    await expect(workspaceRepository.getAccessRole('dana@example.com', 1)).resolves.toBe('admin');
    expect(prismaMock.workspaceAccess.findUnique).toHaveBeenCalledTimes(1);
    await workspaceRepository.getAccessRole('dana@example.com', 2);
    expect(prismaMock.workspaceAccess.findUnique).toHaveBeenCalledTimes(2);
  });

  test('"no access" is cached too, and a grant clears it at once', async () => {
    workspaceRepository.accessRoleCacheTtlMs = 30_000;
    prismaMock.workspaceAccess.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ role: 'viewer' });
    await expect(workspaceRepository.getAccessRole('lee@example.com', 3)).resolves.toBeNull();
    await expect(workspaceRepository.getAccessRole('lee@example.com', 3)).resolves.toBeNull();
    prismaMock.workspaceAccess.upsert.mockResolvedValue({});
    await workspaceRepository.grantAccess('lee@example.com', 3, 'viewer');
    await expect(workspaceRepository.getAccessRole('lee@example.com', 3)).resolves.toBe('viewer');
  });

  test('a revoke clears it at once', async () => {
    workspaceRepository.accessRoleCacheTtlMs = 30_000;
    prismaMock.workspaceAccess.findUnique.mockResolvedValueOnce({ role: 'admin' }).mockResolvedValueOnce(null);
    await workspaceRepository.getAccessRole('kim@example.com', 4);
    prismaMock.workspaceAccess.delete.mockResolvedValue({});
    await workspaceRepository.revokeAccess('kim@example.com', 4);
    await expect(workspaceRepository.getAccessRole('kim@example.com', 4)).resolves.toBeNull();
  });

  test('the agent tier\'s technician check is cached the same way, apart from the role', async () => {
    workspaceRepository.accessRoleCacheTtlMs = 30_000;
    prismaMock.technician.findFirst.mockResolvedValue({ id: 8 });
    prismaMock.workspaceAccess.findUnique.mockResolvedValue(null);
    await expect(workspaceRepository.hasActiveTechnician('agent@example.com', 1)).resolves.toBe(true);
    await expect(workspaceRepository.hasActiveTechnician('agent@example.com', 1)).resolves.toBe(true);
    await expect(workspaceRepository.getAccessRole('agent@example.com', 1)).resolves.toBeNull();
    expect(prismaMock.technician.findFirst).toHaveBeenCalledTimes(1);
    expect(prismaMock.workspaceAccess.findUnique).toHaveBeenCalledTimes(1);
  });

  test('a read in flight when a revoke lands never writes its old answer back', async () => {
    workspaceRepository.accessRoleCacheTtlMs = 30_000;
    let answer;
    prismaMock.workspaceAccess.findUnique
      .mockImplementationOnce(() => new Promise((r) => { answer = r; }))
      .mockResolvedValueOnce(null);
    const inFlight = workspaceRepository.getAccessRole('ray@example.com', 6);
    prismaMock.workspaceAccess.delete.mockResolvedValue({});
    await workspaceRepository.revokeAccess('ray@example.com', 6);
    answer({ role: 'admin' }); // read before the revoke committed
    await expect(inFlight).resolves.toBe('admin');
    await expect(workspaceRepository.getAccessRole('ray@example.com', 6)).resolves.toBeNull();
    expect(prismaMock.workspaceAccess.findUnique).toHaveBeenCalledTimes(2);
  });

  test('switching a technician off clears the cached technician checks', async () => {
    workspaceRepository.accessRoleCacheTtlMs = 30_000;
    prismaMock.technician.findFirst.mockResolvedValueOnce({ id: 8 }).mockResolvedValueOnce(null);
    await expect(workspaceRepository.hasActiveTechnician('agent2@example.com', 1)).resolves.toBe(true);
    technicianAccessChanged(); // what technicianRepository calls on a deactivation
    await expect(workspaceRepository.hasActiveTechnician('agent2@example.com', 1)).resolves.toBe(false);
  });

  test('a sync deactivation in technicianRepository fires that hook', async () => {
    const { default: technicianRepository } = await import('../src/services/technicianRepository.js');
    const { onTechnicianAccessChanged } = await import('../src/services/accessCacheBus.js');
    const seen = jest.fn();
    const off = onTechnicianAccessChanged(seen);
    prismaMock.technician.updateMany.mockResolvedValueOnce({ count: 2 }).mockResolvedValueOnce({ count: 0 });
    await technicianRepository.deactivateNotInList(1, [101n]);
    expect(seen).toHaveBeenCalledTimes(1);
    await technicianRepository.deactivateNotInList(1, [101n]); // nothing switched off, nothing cleared
    expect(seen).toHaveBeenCalledTimes(1);
    off();
  });

  test('a database error is never cached', async () => {
    workspaceRepository.accessRoleCacheTtlMs = 30_000;
    prismaMock.workspaceAccess.findUnique.mockRejectedValueOnce(new Error('pool timeout')).mockResolvedValueOnce({ role: 'admin' });
    await expect(workspaceRepository.getAccessRole('ana@example.com', 5)).rejects.toThrow('Failed to check workspace access');
    await expect(workspaceRepository.getAccessRole('ana@example.com', 5)).resolves.toBe('admin');
  });
});
