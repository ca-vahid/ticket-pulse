import { jest } from '@jest/globals';

const ticketRepositoryMock = {
  getByFreshserviceIds: jest.fn(),
  upsert: jest.fn(),
};
const ticketActivityRepositoryMock = {
  create: jest.fn(),
};
const noiseRuleServiceMock = {
  evaluate: jest.fn(),
};
const ticketPriorityEventServiceMock = {
  recordFreshServicePriorityChange: jest.fn(),
};
const notificationPreferenceServiceMock = {
  queueNotificationsForFreshServiceAssignment: jest.fn(),
};
const requesterRepositoryMock = {
  findByFreshserviceId: jest.fn(),
  upsert: jest.fn(),
};
const ticketLifecycleNotificationServiceMock = {
  emitTicketLifecycleNotifications: jest.fn(),
};
const prismaMock = {
  ticket: {
    update: jest.fn(),
  },
  ticketAssignmentEpisode: {
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
};
const clearReadCacheMock = jest.fn();
// Live-queue SSE (FR 08-07 #13): syncService lazily imports the sse routes
// module for its broadcast manager — intercept it so ingest tests can assert
// (or rule out) the 'ticket-change' broadcast.
const sseManagerMock = {
  broadcast: jest.fn(),
};

jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({
  sseManager: sseManagerMock,
  default: {},
}));

jest.unstable_mockModule('../src/integrations/freshservice.js', () => ({
  createFreshServiceClient: jest.fn(),
  FORBIDDEN_TICKET: Symbol('forbidden-ticket'),
}));

jest.unstable_mockModule('../src/integrations/freshserviceTransformer.js', () => ({
  transformTickets: jest.fn(() => []),
  transformAgents: jest.fn(() => []),
  mapTechnicianIds: jest.fn((tickets) => tickets),
  analyzeTicketActivities: jest.fn(),
  transformTicketThreadEntries: jest.fn(() => []),
  transformTicketConversationEntries: jest.fn(() => []),
  getStatusString: jest.fn((id) => ({ 2: 'Open', 3: 'Pending', 4: 'Resolved', 5: 'Closed' }[id] || 'Open')),
  getPriorityNumber: jest.fn((id) => (id >= 1 && id <= 4 ? id : 3)),
}));

jest.unstable_mockModule('../src/utils/parallelPool.js', () => ({
  runJobsInPool: jest.fn(),
}));

jest.unstable_mockModule('../src/services/technicianRepository.js', () => ({
  default: { getAll: jest.fn(), upsert: jest.fn(), deactivateNotInList: jest.fn() },
}));

jest.unstable_mockModule('../src/services/ticketRepository.js', () => ({
  default: ticketRepositoryMock,
}));

jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({
  default: ticketActivityRepositoryMock,
}));

jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({
  default: requesterRepositoryMock,
}));

jest.unstable_mockModule('../src/services/ticketThreadRepository.js', () => ({
  default: {},
}));

jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({
  default: {
    getFreshServiceConfig: jest.fn(),
    getFreshServiceConfigForWorkspace: jest.fn(),
    get: jest.fn(),
  },
}));

jest.unstable_mockModule('../src/services/syncLogRepository.js', () => ({
  default: {},
}));

jest.unstable_mockModule('../src/services/csatService.js', () => ({
  default: {},
}));

jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({
  default: noiseRuleServiceMock,
}));

jest.unstable_mockModule('../src/services/assignmentRepository.js', () => ({
  default: {},
}));

jest.unstable_mockModule('../src/services/assignmentPipelineService.js', () => ({
  default: {},
}));

jest.unstable_mockModule('../src/services/freshServiceActionService.js', () => ({
  default: {},
}));

jest.unstable_mockModule('../src/services/ticketPriorityEventService.js', () => ({
  default: ticketPriorityEventServiceMock,
}));

jest.unstable_mockModule('../src/services/notificationPreferenceService.js', () => ({
  default: notificationPreferenceServiceMock,
}));

jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({
  default: ticketLifecycleNotificationServiceMock,
}));

jest.unstable_mockModule('../src/services/assignmentFlowGuards.js', () => ({
  shouldTriggerAssignmentForLatestRun: jest.fn(),
  shouldTriggerClassificationForLatestRun: jest.fn(),
}));

jest.unstable_mockModule('../src/services/activitySyncFreshness.js', () => ({
  getActivityRefreshReason: jest.fn(),
}));

jest.unstable_mockModule('../src/services/prisma.js', () => ({
  default: prismaMock,
}));

jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.unstable_mockModule('../src/services/dashboardReadCache.js', () => ({
  clearReadCache: clearReadCacheMock,
}));


const { default: syncService } = await import('../src/services/syncService.js');
const logger = (await import('../src/utils/logger.js')).default;

/**
 * Episode reconcile: two episodes in one activity analysis can share a start
 * (two hand-offs in the same second). The second insert must not abort the
 * loop; later episodes still land and nothing is logged as an error.
 */
describe('_reconcileEpisodes with a shared start', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.ticketAssignmentEpisode.findMany.mockResolvedValue([]);
  });

  test('skips a duplicate start inside one analysis and keeps going', async () => {
    prismaMock.ticketAssignmentEpisode.create.mockResolvedValue({});
    const techs = new Map([['Alex Example', 1], ['Sam Example', 2], ['Kim Example', 3]]);
    await syncService._reconcileEpisodes(10, 1, {
      episodes: [
        { agentName: 'Alex Example', startedAt: '2025-03-01T10:00:00Z', endedAt: '2025-03-01T10:00:00Z', endMethod: 'reassigned' },
        { agentName: 'Sam Example', startedAt: '2025-03-01T10:00:00Z', endedAt: '2025-03-02T09:00:00Z', endMethod: 'reassigned' },
        { agentName: 'Kim Example', startedAt: '2025-03-02T09:00:00Z' },
      ],
    }, techs);
    expect(prismaMock.ticketAssignmentEpisode.create).toHaveBeenCalledTimes(2);
    const starts = prismaMock.ticketAssignmentEpisode.create.mock.calls.map(([a]) => a.data.startedAt.toISOString());
    expect(starts).toEqual(['2025-03-01T10:00:00.000Z', '2025-03-02T09:00:00.000Z']);
    expect(logger.error).not.toHaveBeenCalled();
  });

  test('a unique clash from the database is treated as already there', async () => {
    const clash = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    prismaMock.ticketAssignmentEpisode.create
      .mockRejectedValueOnce(clash)
      .mockResolvedValue({});
    const techs = new Map([['Alex Example', 1], ['Kim Example', 3]]);
    await syncService._reconcileEpisodes(11, 1, {
      episodes: [
        { agentName: 'Alex Example', startedAt: '2025-04-01T10:00:00Z' },
        { agentName: 'Kim Example', startedAt: '2025-04-02T10:00:00Z' },
      ],
    }, techs);
    expect(prismaMock.ticketAssignmentEpisode.create).toHaveBeenCalledTimes(2);
    expect(logger.error).not.toHaveBeenCalled();
  });

  test('other database errors are still logged', async () => {
    prismaMock.ticketAssignmentEpisode.create.mockRejectedValue(Object.assign(new Error('boom'), { code: 'P1001' }));
    await syncService._reconcileEpisodes(12, 1, {
      episodes: [{ agentName: 'Alex Example', startedAt: '2025-05-01T10:00:00Z' }],
    }, new Map([['Alex Example', 1]]));
    expect(logger.error).toHaveBeenCalled();
  });
});