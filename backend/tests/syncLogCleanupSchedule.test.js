import { jest } from '@jest/globals';

/**
 * Perf plan Phase 1 / D6 (6 Dec 2026): sync_logs retention is on the clock in
 * scheduledSyncService — daily 03:55 Pacific, 30 days kept, plain cron values,
 * kill switch SYNC_LOG_CLEANUP=false, stopped with the rest.
 */
const jobs = [];
const cronScheduleMock = jest.fn(() => {
  const job = { stop: jest.fn() };
  jobs.push(job);
  return job;
});
const cleanOldLogsMock = jest.fn();
const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

jest.unstable_mockModule('node-cron', () => ({ default: { schedule: cronScheduleMock } }));
jest.unstable_mockModule('../src/services/syncService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/assignmentRepository.js', () => ({ default: { getConfig: jest.fn() } }));
jest.unstable_mockModule('../src/services/vacationTrackerService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/vacationTrackerRepository.js', () => ({ default: { getConfig: jest.fn() } }));
jest.unstable_mockModule('../src/services/calendarLeaveService.js', () => ({ default: { getConfig: jest.fn() } }));
jest.unstable_mockModule('../src/services/syncLogRepository.js', () => ({
  default: { createLog: jest.fn(), completeLog: jest.fn(), failLog: jest.fn(), getLatestSuccessful: jest.fn(), cleanOldLogs: cleanOldLogsMock },
}));
jest.unstable_mockModule('../src/services/workspaceRepository.js', () => ({ default: { getAllActive: jest.fn() } }));
jest.unstable_mockModule('../src/services/emailPollingService.js', () => ({ default: { startAll: jest.fn() } }));
jest.unstable_mockModule('../src/services/assignmentDailyReviewService.js', () => ({ default: { maybeRunScheduledReview: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: loggerMock }));

const { default: scheduledSyncService } = await import('../src/services/scheduledSyncService.js');

beforeEach(() => {
  jest.clearAllMocks();
  jobs.length = 0;
  delete process.env.SYNC_LOG_CLEANUP;
  delete process.env.SYNC_LOG_RETENTION_DAYS;
  scheduledSyncService.syncLogCleanupJob = null;
});

describe('startSyncLogCleanup', () => {
  test('daily at 03:55 Pacific, plain cron values', () => {
    scheduledSyncService.startSyncLogCleanup();
    const [expression, , options] = cronScheduleMock.mock.calls[0];
    expect(expression).toBe('55 3 * * *');
    expect(expression).not.toMatch(/[-/]/);
    expect(options).toEqual({ scheduled: true, timezone: 'America/Vancouver' });
  });

  test('the tick keeps 30 days; a failure is only a warning', async () => {
    scheduledSyncService.startSyncLogCleanup();
    const tick = cronScheduleMock.mock.calls[0][1];
    cleanOldLogsMock.mockResolvedValue(1200);
    await tick();
    expect(cleanOldLogsMock).toHaveBeenCalledWith(30);
    cleanOldLogsMock.mockRejectedValue(new Error('boom'));
    await expect(tick()).resolves.toBeUndefined();
    expect(loggerMock.warn).toHaveBeenCalledWith('Sync log cleanup failed (non-fatal): boom');
  });

  test('SYNC_LOG_RETENTION_DAYS changes the window (never under 7 days)', async () => {
    process.env.SYNC_LOG_RETENTION_DAYS = '3';
    scheduledSyncService.startSyncLogCleanup();
    await cronScheduleMock.mock.calls[0][1]();
    expect(cleanOldLogsMock).toHaveBeenCalledWith(7);
  });

  test('the kill switch registers nothing; stopAll stops it', () => {
    process.env.SYNC_LOG_CLEANUP = 'false';
    scheduledSyncService.startSyncLogCleanup();
    expect(cronScheduleMock).not.toHaveBeenCalled();
    delete process.env.SYNC_LOG_CLEANUP;
    scheduledSyncService.startSyncLogCleanup();
    scheduledSyncService.stopAll();
    expect(jobs[0].stop).toHaveBeenCalledTimes(1);
    expect(scheduledSyncService.syncLogCleanupJob).toBeNull();
  });
});
