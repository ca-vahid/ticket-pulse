import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

const prismaMock = {
  ticket: {
    count: jest.fn(),
    findMany: jest.fn(),
    findFirst: jest.fn(),
  },
  notificationWorkflow: {
    groupBy: jest.fn(),
    count: jest.fn(),
  },
  notificationWorkflowRun: {
    findFirst: jest.fn(),
    count: jest.fn(),
  },
  notificationWorkflowStepRun: {
    findMany: jest.fn(),
  },
  notificationDelivery: {
    create: jest.fn(),
    count: jest.fn(),
    findMany: jest.fn(),
    groupBy: jest.fn(),
  },
  aiProviderAttempt: {
    groupBy: jest.fn(),
  },
};

const repositoryMock = {
  listWorkflows: jest.fn(),
  ensureDefaultWorkflows: jest.fn(),
  getWorkflow: jest.fn(),
  createWorkflowVariant: jest.fn(),
  duplicateWorkflowVariant: jest.fn(),
  updateWorkflowRouting: jest.fn(),
  setWorkflowArchived: jest.fn(),
  deleteArchivedWorkflowVariant: jest.fn(),
  listAuditRuns: jest.fn(),
  attachWorkflowScheduleModes: jest.fn(async (runs) => runs),
  listRuns: jest.fn(),
  saveDraft: jest.fn(),
  publishWorkflow: jest.fn(),
  setWorkflowMockMode: jest.fn(),
  setWorkflowEnabled: jest.fn(),
};

const buildNotificationLlmContextMock = jest.fn();
const summarizeNotificationLlmContextMock = jest.fn();
const getNotificationLlmToolPolicyMock = jest.fn();
const processDeliveryMock = jest.fn();
const finalizeWorkflowSendEmailMock = jest.fn();
const getSendGridConfigMock = jest.fn();
const listWorkspaceEmailBlocksMock = jest.fn();
const createWorkspaceEmailBlockMock = jest.fn();
const updateWorkspaceEmailBlockMock = jest.fn();
const deleteWorkspaceEmailBlockMock = jest.fn();
const setDefaultWorkspaceEmailBlockMock = jest.fn();
const getWorkspaceSignatureMock = jest.fn();
const upsertWorkspaceSignatureMock = jest.fn();

jest.unstable_mockModule('../src/services/prisma.js', () => ({
  default: prismaMock,
}));

jest.unstable_mockModule('../src/middleware/auth.js', () => ({
  requireAdmin: (_req, _res, next) => next(),
}));

jest.unstable_mockModule('../src/services/notificationWorkflowRepository.js', () => ({
  default: repositoryMock,
}));

const engineMock = { executePreview: jest.fn() };
jest.unstable_mockModule('../src/services/notificationWorkflowEngine.js', () => ({
  default: engineMock,
  finalizeWorkflowSendEmail: finalizeWorkflowSendEmailMock,
  sanitizeWorkflowAuditPayload: (value) => value,
}));

jest.unstable_mockModule('../src/services/notificationDeliveryService.js', () => ({
  processDelivery: processDeliveryMock,
}));

jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({
  default: {
    getSendGridConfig: getSendGridConfigMock,
  },
}));

jest.unstable_mockModule('../src/services/notificationWorkflowSignatureService.js', () => ({
  createWorkspaceEmailBlock: createWorkspaceEmailBlockMock,
  deleteWorkspaceEmailBlock: deleteWorkspaceEmailBlockMock,
  getWorkspaceSignature: getWorkspaceSignatureMock,
  listWorkspaceEmailBlocks: listWorkspaceEmailBlocksMock,
  setDefaultWorkspaceEmailBlock: setDefaultWorkspaceEmailBlockMock,
  updateWorkspaceEmailBlock: updateWorkspaceEmailBlockMock,
  upsertWorkspaceSignature: upsertWorkspaceSignatureMock,
}));

jest.unstable_mockModule('../src/services/notificationWorkflowPolicyService.js', () => ({
  enrichEventContextWithNotificationPolicy: jest.fn((context) => context),
  getNotificationWorkflowSchedulePreview: jest.fn(),
  getNotificationWorkflowPolicy: jest.fn(),
  isOffHoursWorkflow: jest.fn(),
  selectWorkflowsForNotificationTiming: jest.fn((workflows) => ({
    selected: workflows,
    suppressed: [],
    mode: 'standard',
    reason: null,
  })),
  updateNotificationWorkflowPolicy: jest.fn(),
}));

jest.unstable_mockModule('../src/services/notificationContextEnrichmentService.js', () => ({
  buildNotificationLlmContext: buildNotificationLlmContextMock,
  summarizeNotificationLlmContext: summarizeNotificationLlmContextMock,
}));

jest.unstable_mockModule('../src/services/notificationLlmToolPolicyService.js', () => ({
  getNotificationLlmToolPolicy: getNotificationLlmToolPolicyMock,
  notificationLlmToolCatalog: jest.fn(),
  normalizeNotificationLlmToolPolicy: jest.fn((policy) => policy),
  updateNotificationLlmToolPolicy: jest.fn(),
}));

jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: {
    warn: jest.fn(),
    info: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const { default: notificationWorkflowRoutes, duplicateReminderWarning, buildPreviewEventContext } = await import('../src/routes/notificationWorkflow.routes.js');

const sampleTicket = {
  id: 501,
  workspaceId: 1,
  freshserviceTicketId: BigInt(225001),
  subject: 'VPN access problem',
  status: 'Open',
  priority: 3,
  assessedPriority: 'High',
  toEmails: ['helpdesk@example.com'],
  ccEmails: ['manager@example.com'],
  replyCcEmails: [],
  fwdEmails: [],
  category: 'Access',
  subCategory: 'VPN',
  ticketCategory: 'IT',
  tpSkill: 'Network',
  tpSubskill: 'VPN',
  isNoise: false,
  createdAt: new Date('2026-05-29T18:30:00.000Z'),
  assignedAt: null,
  resolvedAt: null,
  closedAt: null,
  freshserviceUpdatedAt: new Date('2026-05-29T19:00:00.000Z'),
  workspace: { id: 1, name: 'IT', defaultTimezone: 'America/Vancouver' },
  requester: {
    id: 40,
    name: 'Requester',
    email: 'requester@example.com',
    department: 'Operations',
    jobTitle: 'Lead',
  },
  assignedTech: {
    id: 12,
    name: 'Agent',
    email: 'agent@example.com',
    location: 'Vancouver',
    timezone: 'America/Vancouver',
  },
  internalCategory: { id: 5, name: 'Network' },
  internalSubcategory: { id: 6, name: 'VPN' },
};

function buildApp(workspaceId = 1) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.workspaceId = workspaceId;
    req.session = { user: { role: 'admin', email: 'admin@example.com' } };
    next();
  });
  app.use('/api/notification-workflows', notificationWorkflowRoutes);
  app.use((error, _req, res, _next) => {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
      details: error.details || null,
    });
  });
  return app;
}

describe('notification workflow routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.ticket.count.mockResolvedValue(1);
    prismaMock.ticket.findMany.mockResolvedValue([sampleTicket]);
    prismaMock.ticket.findFirst.mockResolvedValue(sampleTicket);
    prismaMock.notificationWorkflow.groupBy.mockResolvedValue([
      { isEnabled: true, _count: { _all: 2 } },
      { isEnabled: false, _count: { _all: 1 } },
    ]);
    prismaMock.notificationWorkflow.count.mockResolvedValue(1);
    prismaMock.notificationWorkflowRun.findFirst.mockResolvedValue(null);
    prismaMock.notificationWorkflowRun.count.mockResolvedValue(4);
    prismaMock.notificationWorkflowStepRun.findMany.mockResolvedValue([]);
    prismaMock.aiProviderAttempt.groupBy.mockResolvedValue([]);
    prismaMock.notificationDelivery.create.mockImplementation(({ data }) => Promise.resolve({ id: 900, ...data }));
    prismaMock.notificationDelivery.count.mockResolvedValue(3);
    prismaMock.notificationDelivery.findMany.mockResolvedValue([]);
    prismaMock.notificationDelivery.groupBy.mockResolvedValue([]);
    getSendGridConfigMock.mockResolvedValue({ configured: true, mode: 'mock' });
    processDeliveryMock.mockResolvedValue({ success: true, providerMessageId: 'sg-test' });
    finalizeWorkflowSendEmailMock.mockImplementation(async ({ email }) => email);
    listWorkspaceEmailBlocksMock.mockResolvedValue({
      items: [
        { id: 11, workspaceId: 1, type: 'header', name: 'Default header', enabled: true, isDefault: true, html: '<p>Header</p>', text: 'Header' },
        { id: 12, workspaceId: 1, type: 'footer', name: 'Default footer', enabled: true, isDefault: true, html: '<p>Footer</p>', text: 'Footer' },
      ],
      headers: [{ id: 11, workspaceId: 1, type: 'header', name: 'Default header', enabled: true, isDefault: true, html: '<p>Header</p>', text: 'Header' }],
      footers: [{ id: 12, workspaceId: 1, type: 'footer', name: 'Default footer', enabled: true, isDefault: true, html: '<p>Footer</p>', text: 'Footer' }],
      maxHtmlBytes: 524288,
    });
    createWorkspaceEmailBlockMock.mockResolvedValue({ id: 13, workspaceId: 1, type: 'footer', name: 'Alt footer' });
    updateWorkspaceEmailBlockMock.mockResolvedValue({ id: 12, workspaceId: 1, type: 'footer', name: 'Updated footer' });
    deleteWorkspaceEmailBlockMock.mockResolvedValue({ id: 12, workspaceId: 1, type: 'footer', name: 'Deleted footer' });
    setDefaultWorkspaceEmailBlockMock.mockResolvedValue({ id: 12, workspaceId: 1, type: 'footer', name: 'Default footer' });
    getWorkspaceSignatureMock.mockResolvedValue({ enabled: true, html: '<p>Footer</p>', text: 'Footer', maxHtmlBytes: 524288 });
    upsertWorkspaceSignatureMock.mockResolvedValue({ workspaceId: 1 });
    repositoryMock.getWorkflow.mockResolvedValue({
      id: 7,
      workspaceId: 1,
      key: 'ticket_created',
      name: 'Ticket arrived',
      triggerType: 'ticket.created',
      routingMode: 'exclusive',
      routingPriority: 100,
      routingRule: null,
      isDefaultVariant: true,
      archivedAt: null,
      publishedVersion: 1,
    });
    repositoryMock.listWorkflows.mockResolvedValue([
      {
        id: 7,
        workspaceId: 1,
        key: 'ticket_created',
        name: 'Ticket arrived',
        triggerType: 'ticket.created',
        routingMode: 'exclusive',
        routingPriority: 100,
        routingRule: null,
        isDefaultVariant: true,
        archivedAt: null,
        publishedVersion: 1,
        draftDefinition: { metadata: { scheduleMode: 'standard' } },
        publishedDefinition: { metadata: { scheduleMode: 'standard' } },
      },
    ]);
    repositoryMock.ensureDefaultWorkflows.mockResolvedValue([]);
    repositoryMock.createWorkflowVariant.mockResolvedValue({
      id: 81,
      workspaceId: 1,
      key: 'ticket_created_brisbane',
      name: 'Brisbane variant',
      triggerType: 'ticket.created',
      routingMode: 'exclusive',
      routingPriority: 25,
      routingRule: { '==': [{ var: 'requester.regionKey' }, 'AU-BRISBANE'] },
      isDefaultVariant: false,
      archivedAt: null,
      publishedVersion: 0,
    });
    repositoryMock.duplicateWorkflowVariant.mockResolvedValue({
      id: 82,
      workspaceId: 1,
      key: 'ticket_created_copy',
      name: 'Ticket arrived variant',
      triggerType: 'ticket.created',
      routingMode: 'exclusive',
      routingPriority: 60,
      routingRule: { '==': [{ var: 'requester.regionKey' }, 'AU-BRISBANE'] },
      isDefaultVariant: false,
      archivedAt: null,
      publishedVersion: 0,
    });
    repositoryMock.updateWorkflowRouting.mockResolvedValue({
      id: 81,
      workspaceId: 1,
      routingMode: 'additive',
      routingPriority: 30,
      routingRule: { '==': [{ var: 'requester.locationKey' }, 'AU-BRISBANE'] },
    });
    repositoryMock.setWorkflowArchived.mockResolvedValue({
      id: 81,
      workspaceId: 1,
      archivedAt: new Date('2026-06-04T00:00:00.000Z'),
      archivedBy: 'admin@example.com',
      isEnabled: false,
    });
    repositoryMock.listAuditRuns.mockResolvedValue([]);
    repositoryMock.listRuns.mockResolvedValue([]);
    getNotificationLlmToolPolicyMock.mockResolvedValue({
      mode: 'context_only',
      enabledTools: [],
      toolSettings: {},
    });
    buildNotificationLlmContextMock.mockResolvedValue({
      bundleVersion: 1,
      generatedAt: '2026-05-31T00:00:00.000Z',
      ticket: { freshserviceTicketId: '225001' },
    });
    summarizeNotificationLlmContextMock.mockReturnValue({
      enabled: true,
      mode: 'context_only',
    });
  });

  test('email block routes list workspace-scoped blocks', async () => {
    const response = await request(buildApp(3))
      .get('/api/notification-workflows/email-blocks')
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.data.headers).toHaveLength(1);
    expect(listWorkspaceEmailBlocksMock).toHaveBeenCalledWith(3);
  });

  test('email block routes create update default and delete blocks', async () => {
    await request(buildApp())
      .post('/api/notification-workflows/email-blocks')
      .send({ type: 'footer', name: 'Alt footer', html: '<p>Alt</p>' })
      .expect(201);
    expect(createWorkspaceEmailBlockMock).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ type: 'footer', name: 'Alt footer' }),
      expect.objectContaining({ email: 'admin@example.com' }),
    );

    await request(buildApp())
      .put('/api/notification-workflows/email-blocks/12')
      .send({ name: 'Updated footer', enabled: false })
      .expect(200);
    expect(updateWorkspaceEmailBlockMock).toHaveBeenCalledWith(
      1,
      12,
      expect.objectContaining({ name: 'Updated footer', enabled: false }),
      expect.objectContaining({ email: 'admin@example.com' }),
    );

    await request(buildApp())
      .post('/api/notification-workflows/email-blocks/12/default')
      .expect(200);
    expect(setDefaultWorkspaceEmailBlockMock).toHaveBeenCalledWith(
      1,
      12,
      expect.objectContaining({ email: 'admin@example.com' }),
    );

    await request(buildApp())
      .delete('/api/notification-workflows/email-blocks/12')
      .expect(200);
    expect(deleteWorkspaceEmailBlockMock).toHaveBeenCalledWith(1, 12);
  });

  test('email block routes return not found when a block is outside the workspace scope', async () => {
    const error = new Error('Email branding block not found');
    error.statusCode = 404;
    updateWorkspaceEmailBlockMock.mockRejectedValueOnce(error);

    const response = await request(buildApp(2))
      .put('/api/notification-workflows/email-blocks/12')
      .send({ name: 'Wrong workspace' })
      .expect(404);

    expect(response.body.success).toBe(false);
    expect(response.body.message).toBe('Email branding block not found');
    expect(updateWorkspaceEmailBlockMock).toHaveBeenCalledWith(
      2,
      12,
      expect.objectContaining({ name: 'Wrong workspace' }),
      expect.any(Object),
    );
  });

  test('legacy signature routes still read and write the default footer shape', async () => {
    const getResponse = await request(buildApp())
      .get('/api/notification-workflows/signature')
      .expect(200);

    expect(getResponse.body.data).toEqual(expect.objectContaining({
      enabled: true,
      html: '<p>Footer</p>',
      text: 'Footer',
    }));
    expect(getWorkspaceSignatureMock).toHaveBeenCalledWith(1);

    const putResponse = await request(buildApp())
      .put('/api/notification-workflows/signature')
      .send({ enabled: true, html: '<p>Updated</p>' })
      .expect(200);

    expect(putResponse.body.data).toEqual(expect.objectContaining({ enabled: true }));
    expect(upsertWorkspaceSignatureMock).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ enabled: true, html: '<p>Updated</p>' }),
      expect.objectContaining({ email: 'admin@example.com' }),
    );
  });

  test('variant lifecycle routes create duplicate update routing archive and delete within workspace', async () => {
    const routingRule = { '==': [{ var: 'requester.regionKey' }, 'AU-BRISBANE'] };

    const createResponse = await request(buildApp(3))
      .post('/api/notification-workflows')
      .send({
        triggerType: 'ticket.created',
        name: 'Brisbane variant',
        routingMode: 'exclusive',
        routingPriority: 25,
        routingRule,
      })
      .expect(201);

    expect(createResponse.body.data).toEqual(expect.objectContaining({
      id: 81,
      isDefaultVariant: false,
      publishedVersion: 0,
    }));
    expect(repositoryMock.createWorkflowVariant).toHaveBeenCalledWith(
      3,
      expect.objectContaining({ triggerType: 'ticket.created', routingRule }),
      expect.objectContaining({ email: 'admin@example.com' }),
    );

    await request(buildApp(3))
      .post('/api/notification-workflows/81/duplicate')
      .send({ name: 'Brisbane variant copy' })
      .expect(201);
    expect(repositoryMock.duplicateWorkflowVariant).toHaveBeenCalledWith(
      3,
      '81',
      expect.objectContaining({ name: 'Brisbane variant copy' }),
      expect.objectContaining({ email: 'admin@example.com' }),
    );

    await request(buildApp(3))
      .put('/api/notification-workflows/81/routing')
      .send({
        routingMode: 'additive',
        routingPriority: 30,
        routingRule: { '==': [{ var: 'requester.locationKey' }, 'AU-BRISBANE'] },
      })
      .expect(200);
    expect(repositoryMock.updateWorkflowRouting).toHaveBeenCalledWith(
      3,
      '81',
      expect.objectContaining({ routingMode: 'additive', routingPriority: 30 }),
      expect.objectContaining({ email: 'admin@example.com' }),
    );

    await request(buildApp(3))
      .put('/api/notification-workflows/81/archive')
      .send({ archived: true })
      .expect(200);
    expect(repositoryMock.setWorkflowArchived).toHaveBeenCalledWith(
      3,
      '81',
      true,
      expect.objectContaining({ email: 'admin@example.com' }),
    );

    repositoryMock.deleteArchivedWorkflowVariant.mockResolvedValueOnce({
      id: 81,
      deleted: true,
      deletedRunCount: 2,
    });

    const deleteResponse = await request(buildApp(3))
      .delete('/api/notification-workflows/81')
      .expect(200);

    expect(deleteResponse.body.data).toEqual(expect.objectContaining({
      id: 81,
      deleted: true,
    }));
    expect(repositoryMock.deleteArchivedWorkflowVariant).toHaveBeenCalledWith(
      3,
      '81',
    );
  });

  test('preview-tickets searches numeric input as a FreshService ticket number', async () => {
    const response = await request(buildApp())
      .get('/api/notification-workflows/preview-tickets')
      .query({ search: '225001' })
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.data.items[0]).toEqual(expect.objectContaining({
      id: 501,
      freshserviceTicketId: '225001',
      subject: 'VPN access problem',
    }));
    expect(prismaMock.ticket.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        workspaceId: 1,
        AND: expect.arrayContaining([
          expect.objectContaining({
            OR: expect.arrayContaining([
              { freshserviceTicketId: BigInt(225001) },
            ]),
          }),
        ]),
      }),
    }));
  });

  test('routing metadata lists normalized requester values for the workspace', async () => {
    prismaMock.ticket.findMany.mockResolvedValueOnce([{
      ...sampleTicket,
      requester: {
        ...sampleTicket.requester,
        department: 'Brisbane',
        entraOfficeLocation: null,
        entraCity: null,
        entraCountry: null,
        entraCountryCode: null,
      },
    }]);

    const response = await request(buildApp())
      .get('/api/notification-workflows/routing/metadata')
      .query({ field: 'requester.regionKey' })
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.data.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ value: 'requester.regionKey', label: 'Requester region' }),
    ]));
    expect(response.body.data.values).toEqual(expect.arrayContaining([
      expect.objectContaining({
        value: 'AU-BRISBANE',
        count: 1,
        sources: expect.arrayContaining(['FreshService fallback']),
      }),
    ]));
  });

  test('routing preview evaluates current routing settings against a real ticket without sending', async () => {
    const brisbaneWorkflow = {
      id: 81,
      workspaceId: 1,
      key: 'ticket_created_brisbane',
      name: 'Brisbane variant',
      triggerType: 'ticket.created',
      routingMode: 'exclusive',
      routingPriority: 1,
      routingRule: { '==': [{ var: 'requester.regionKey' }, 'AU-BRISBANE'] },
      isDefaultVariant: false,
      archivedAt: null,
      publishedVersion: 1,
      draftDefinition: { metadata: { scheduleMode: 'standard' } },
      publishedDefinition: { metadata: { scheduleMode: 'standard' } },
    };
    const brisbaneTicket = {
      ...sampleTicket,
      requester: {
        ...sampleTicket.requester,
        department: 'Brisbane',
        entraOfficeLocation: null,
        entraCity: null,
        entraCountry: 'Australia',
        entraCountryCode: 'AU',
      },
    };
    repositoryMock.getWorkflow.mockResolvedValueOnce(brisbaneWorkflow);
    repositoryMock.listWorkflows.mockResolvedValueOnce([
      {
        id: 7,
        workspaceId: 1,
        key: 'ticket_created',
        name: 'Ticket arrived',
        triggerType: 'ticket.created',
        routingMode: 'exclusive',
        routingPriority: 100,
        routingRule: null,
        isDefaultVariant: true,
        archivedAt: null,
        draftDefinition: { metadata: { scheduleMode: 'standard' } },
        publishedDefinition: { metadata: { scheduleMode: 'standard' } },
      },
      brisbaneWorkflow,
    ]);
    prismaMock.ticket.findFirst.mockResolvedValueOnce(brisbaneTicket);

    const response = await request(buildApp())
      .post('/api/notification-workflows/routing/preview')
      .send({
        workflowId: 81,
        freshserviceTicketId: '225001',
        triggerType: 'ticket.created',
        routingMode: 'exclusive',
        routingPriority: 1,
        routingRule: { '==': [{ var: 'requester.regionKey' }, 'AU-BRISBANE'] },
      })
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.data.requester).toEqual(expect.objectContaining({
      regionKey: 'AU-BRISBANE',
      locationKey: 'AU-BRISBANE',
    }));
    expect(response.body.data.routingPreview).toEqual(expect.objectContaining({
      wouldRunSelectedWorkflow: true,
      selectedWorkflowIds: [81],
      fallbackWorkflowId: null,
    }));
    expect(response.body.data.routingPreview.selectedWorkflows).toEqual([
      expect.objectContaining({ id: 81, name: 'Brisbane variant' }),
    ]);
  });

  // QA 10-20 #8: a Vancouver ticket previewed on the Brisbane variant ran as if it matched.
  describe('preview on a real ticket honours the routing rule', () => {
    const brisbaneVariant = {
      id: 2425,
      workspaceId: 1,
      key: 'ticket_created_brisbane',
      name: 'Brisbane variant',
      triggerType: 'ticket.created',
      routingMode: 'exclusive',
      routingPriority: 50,
      routingRule: { '==': [{ var: 'requester.regionKey' }, 'AU-BRISBANE'] },
      isDefaultVariant: false,
      archivedAt: null,
      publishedVersion: 1,
      draftDefinition: { metadata: { scheduleMode: 'standard' } },
      publishedDefinition: { metadata: { scheduleMode: 'standard' } },
    };
    const theDefault = {
      id: 7, workspaceId: 1, key: 'ticket_created', name: 'Ticket arrived', triggerType: 'ticket.created',
      routingMode: 'exclusive', routingPriority: 100, routingRule: null, isDefaultVariant: true, archivedAt: null,
      draftDefinition: { metadata: { scheduleMode: 'standard' } }, publishedDefinition: { metadata: { scheduleMode: 'standard' } },
    };
    const vancouverTicket = {
      ...sampleTicket,
      requester: { ...sampleTicket.requester, entraOfficeLocation: 'Vancouver', entraCity: 'Vancouver', entraCountry: 'Canada', entraCountryCode: 'CA' },
    };
    beforeEach(() => {
      engineMock.executePreview.mockReset().mockResolvedValue({ status: 'completed', steps: [{ nodeId: 'trigger', status: 'completed' }], state: {} });
      repositoryMock.getWorkflow.mockResolvedValueOnce(brisbaneVariant);
      repositoryMock.listWorkflows.mockResolvedValueOnce([theDefault, brisbaneVariant]);
      prismaMock.ticket.findFirst.mockResolvedValueOnce(vancouverTicket);
    });

    test('a ticket the rule does not match is skipped: no run, and the values the rule read', async () => {
      const response = await request(buildApp())
        .post('/api/notification-workflows/test')
        .send({ workflowId: 2425, ticketId: 501, executeLlm: true })
        .expect(200);
      expect(engineMock.executePreview).not.toHaveBeenCalled();
      expect(response.body.data).toEqual(expect.objectContaining({ status: 'skipped', skipped: { reason: 'routing_rule_not_matched' }, steps: [] }));
      expect(response.body.data.routingPreview.ownRule).toEqual(expect.objectContaining({
        present: true,
        matched: false,
        fields: [expect.objectContaining({ field: 'requester.regionKey', label: 'Requester region' })],
      }));
      expect(response.body.data.routingPreview.ownRule.fields[0].value).not.toBe('AU-BRISBANE');
    });

    test('"Preview anyway" runs it and says routing was ignored', async () => {
      const response = await request(buildApp())
        .post('/api/notification-workflows/test')
        .send({ workflowId: 2425, ticketId: 501, executeLlm: true, ignoreRouting: true })
        .expect(200);
      expect(engineMock.executePreview).toHaveBeenCalledTimes(1);
      expect(response.body.data.status).toBe('completed');
      expect(response.body.data.routingPreview).toEqual(expect.objectContaining({ ignoredRouting: true, wouldRunSelectedWorkflow: false }));
    });

    // QA 12-17 Q-A (review round 1): Test of an unsaved draft runs what a save would store.
    test('an unsaved draft is previewed with its link switches normalised like a save', async () => {
      const definition = {
        version: 1,
        nodes: [
          { id: 'trigger', type: 'trigger', data: {} },
          { id: 'template', type: 'template_render', data: { appendFeedbackLink: true } },
          { id: 'send', type: 'send_email', data: {} },
        ],
        edges: [{ id: 'a', source: 'trigger', target: 'template' }, { id: 'b', source: 'template', target: 'send' }],
        metadata: {},
      };
      await request(buildApp())
        .post('/api/notification-workflows/test')
        .send({ workflowId: 2425, ticketId: 501, ignoreRouting: true, definition })
        .expect(200);
      const ran = engineMock.executePreview.mock.calls[0][0].definition;
      expect(ran.nodes.find((n) => n.id === 'send').data.appendFeedbackLink).toBe(true);
      expect(ran.nodes.find((n) => n.id === 'template').data.appendFeedbackLink).toBe(false);
      expect(definition.nodes[1].data.appendFeedbackLink).toBe(true); // the request body is not mutated
    });
  });

  test('health exposes duplicate mock delivery groups as a warning', async () => {
    prismaMock.notificationDelivery.groupBy.mockResolvedValueOnce([
      {
        ticketId: 501,
        eventType: 'ticket.assigned',
        notificationType: 'ticket.assigned',
        _count: { _all: 2 },
      },
      {
        ticketId: 502,
        eventType: 'ticket.created',
        notificationType: 'ticket.created',
        _count: { _all: 1 },
      },
    ]);
    prismaMock.notificationWorkflowStepRun.findMany.mockResolvedValueOnce([
      {
        nodeType: 'send_email',
        output: { duplicateDelivery: true },
        run: { eventType: 'ticket.assigned', triggerSource: 'freshservice_webhook' },
      },
      {
        nodeType: 'send_email',
        output: { duplicateDelivery: true },
        run: { eventType: 'ticket.assigned', triggerSource: 'freshservice_webhook' },
      },
      {
        nodeType: 'send_email',
        output: { duplicateDelivery: false },
        run: { eventType: 'ticket.created', triggerSource: 'freshservice_sync' },
      },
    ]);
    prismaMock.aiProviderAttempt.groupBy.mockResolvedValueOnce([
      {
        provider: 'openai',
        model: 'gpt-test',
        errorClass: 'bad_request',
        _count: { _all: 2 },
      },
      {
        provider: 'anthropic',
        model: 'claude-sonnet-test',
        errorClass: 'api_timeout',
        _count: { _all: 3 },
      },
    ]);

    const response = await request(buildApp())
      .get('/api/notification-workflows/health')
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.data.duplicateMockDeliveryGroups7d).toEqual([
      {
        ticketId: 501,
        eventType: 'ticket.assigned',
        notificationType: 'ticket.assigned',
        count: 2,
      },
    ]);
    expect(response.body.data.suppressedDuplicateDeliveriesBySource7d).toEqual([
      {
        triggerSource: 'freshservice_webhook',
        eventType: 'ticket.assigned',
        count: 2,
      },
    ]);
    expect(response.body.data.providerSchemaFailures7d).toBe(2);
    expect(response.body.data.providerTimeoutFailures7d).toBe(3);
    expect(response.body.data.providerFailuresSummary7d).toEqual([
      {
        provider: 'anthropic',
        model: 'claude-sonnet-test',
        errorClass: 'api_timeout',
        count: 3,
      },
      {
        provider: 'openai',
        model: 'gpt-test',
        errorClass: 'bad_request',
        count: 2,
      },
    ]);
    expect(response.body.data.warnings).toEqual([
      expect.objectContaining({
        type: 'duplicate_mock_delivery_groups',
        count: 1,
      }),
      expect.objectContaining({
        type: 'provider_schema_failures',
        count: 2,
      }),
      expect.objectContaining({
        type: 'provider_timeout_failures',
        count: 3,
      }),
    ]);
    expect(prismaMock.notificationDelivery.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      by: ['ticketId', 'eventType', 'notificationType'],
      where: expect.objectContaining({
        workspaceId: 1,
        channel: 'email',
        status: 'mocked',
        notificationType: { not: 'notification_workflow_test_email' },
        queuedAt: { gte: expect.any(Date) },
      }),
    }));
    expect(prismaMock.notificationDelivery.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.not.objectContaining({
        ticketId: expect.anything(),
      }),
    }));
    expect(prismaMock.notificationWorkflowStepRun.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        workspaceId: 1,
        nodeType: { in: ['send_email', 'llm_generate'] },
        startedAt: { gte: expect.any(Date) },
      }),
      select: expect.objectContaining({
        nodeType: true,
        output: true,
        run: expect.any(Object),
      }),
    }));
    expect(prismaMock.aiProviderAttempt.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      by: ['provider', 'model', 'errorClass'],
      where: expect.objectContaining({
        workspaceId: 1,
        operation: 'notification_workflow_generation',
        status: 'failed',
        startedAt: { gte: expect.any(Date) },
      }),
      _count: { _all: true },
    }));
    expect(prismaMock.aiProviderAttempt.groupBy.mock.calls[0][0].where).not.toHaveProperty('createdAt');
  });

  test('health exposes operational monitoring warnings for degraded workflow quality', async () => {
    prismaMock.notificationWorkflowStepRun.findMany.mockResolvedValueOnce([
      ...Array.from({ length: 10 }, () => ({
        nodeType: 'send_email',
        output: { duplicateDelivery: true },
        run: { eventType: 'ticket.assigned', triggerSource: 'assignment_pipeline' },
      })),
      {
        nodeType: 'llm_generate',
        output: {
          llm: {
            templateFallbackUsed: true,
            guard: { issues: [{ policyTier: 'hard_block', ruleId: 'internal_reference' }] },
            context: { signalLevel: 'possible_broader_issue' },
          },
        },
        run: { eventType: 'ticket.assigned', triggerSource: 'assignment_pipeline' },
      },
      {
        nodeType: 'llm_generate',
        output: { llm: { context: { signalLevel: 'watch' } } },
        run: { eventType: 'ticket.created', triggerSource: 'freshservice_webhook' },
      },
    ]);
    prismaMock.notificationDelivery.findMany.mockResolvedValueOnce([
      {
        id: 991,
        payload: {
          actionLinks: {
            afterHoursSupport: {
              activeContact: { phone: '+16045551234' },
            },
          },
        },
      },
    ]);

    const response = await request(buildApp())
      .get('/api/notification-workflows/health')
      .expect(200);

    expect(response.body.data.duplicateSuppressions7d).toBe(10);
    expect(response.body.data.workflowQuality7d).toEqual(expect.objectContaining({
      llmGenerateSteps: 2,
      templateFallbacks: 1,
      guardHardBlocks: 1,
      possibleBroaderIssueCount: 1,
      possibleBroaderIssueRatePct: 50,
      payloadMinimizationFailures: 1,
      payloadMinimizationFailureSampleIds: [991],
    }));
    expect(response.body.data.notificationWorkflowHealthThresholds).toEqual(expect.objectContaining({
      duplicateSuppressionSpike7d: 10,
      templateFallbacks7d: 0,
      guardHardBlocks7d: 0,
      payloadMinimizationFailures7d: 0,
      possibleBroaderIssueRatePct: 25,
    }));
    expect(response.body.data.warnings.map((warning) => warning.type)).toEqual([
      'duplicate_suppression_spike',
      'template_fallback_rate',
      'guard_hard_block_count',
      'payload_minimization_failure',
      'possible_broader_issue_rate',
    ]);
    expect(prismaMock.notificationDelivery.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        workspaceId: 1,
        workflowRunId: { not: null },
        notificationType: { not: 'notification_workflow_test_email' },
        queuedAt: { gte: expect.any(Date) },
      }),
      select: expect.objectContaining({
        id: true,
        payload: true,
      }),
    }));
  });

  test('audit run list includes computed health and fallback cause', async () => {
    repositoryMock.listAuditRuns.mockResolvedValueOnce([
      {
        id: 77,
        workspaceId: 1,
        workflowId: 7,
        eventType: 'ticket.assigned',
        status: 'completed',
        executionMode: 'mock',
        startedAt: new Date('2026-06-03T20:10:00.000Z'),
        completedAt: new Date('2026-06-03T20:10:08.000Z'),
        eventContext: {},
        workflow: { id: 7, key: 'ticket_assigned', name: 'Ticket assigned' },
        ticket: { id: 501, freshserviceTicketId: BigInt(225001), subject: 'VPN access problem' },
        steps: [
          {
            id: 701,
            nodeId: 'llm-1',
            nodeType: 'llm_generate',
            status: 'completed',
            input: {},
            output: {
              failed: true,
              failureType: 'provider_or_schema',
              templateFallbackUsed: true,
              error: "400 Unknown parameter: input[2].parsed_arguments",
              provider: 'openai',
              model: 'gpt-5.5',
            },
          },
        ],
        deliveries: [],
        aiProviderAttempts: [
          {
            provider: 'openai',
            model: 'gpt-5.5',
            status: 'failed',
            errorClass: 'bad_request',
            errorMessage: "400 Unknown parameter: input[2].parsed_arguments",
          },
        ],
      },
    ]);

    const response = await request(buildApp())
      .get('/api/notification-workflows/runs?health=completed_with_fallback&search=parsed_arguments')
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0]).toEqual(expect.objectContaining({
      auditId: 'TP-NWF-77',
      health: expect.objectContaining({
        state: 'completed_with_fallback',
        fallbackUsed: true,
        fallbackSummary: expect.objectContaining({
          type: 'provider_or_schema',
          reason: "400 Unknown parameter: input[2].parsed_arguments",
          provider: 'openai',
          model: 'gpt-5.5',
        }),
      }),
      fallbackSummary: expect.objectContaining({
        type: 'provider_or_schema',
      }),
    }));
  });

  test('audit run list marks audit-only LLM findings as warnings', async () => {
    repositoryMock.listAuditRuns.mockResolvedValueOnce([
      {
        id: 88,
        workspaceId: 1,
        status: 'completed',
        eventType: 'ticket.created',
        triggerSource: 'preview',
        executionMode: 'preview',
        startedAt: new Date('2026-06-04T06:00:00.000Z'),
        completedAt: new Date('2026-06-04T06:00:05.000Z'),
        workflow: { id: 7, key: 'ticket_created', name: 'Ticket arrived' },
        ticket: { id: 501, freshserviceTicketId: BigInt(225001), subject: 'VPN access problem' },
        steps: [
          {
            id: 702,
            nodeId: 'llm-1',
            nodeType: 'llm_generate',
            status: 'completed',
            input: {},
            output: {
              llm: {
                provider: 'anthropic',
                model: 'claude-sonnet-4-6',
                warning: 'Requester-facing LLM output has audit-only style findings.',
                guard: {
                  accepted: true,
                  auditOnlyIssues: [{ id: 'playful_tone', policyTier: 'audit_only', actionTaken: 'warned' }],
                },
              },
            },
          },
        ],
        deliveries: [],
        aiProviderAttempts: [],
      },
    ]);

    const response = await request(buildApp())
      .get('/api/notification-workflows/runs')
      .expect(200);

    expect(response.body.data[0].health).toEqual(expect.objectContaining({
      state: 'completed_with_warning',
      degraded: true,
    }));
    expect(response.body.data[0].warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'llm_warning',
        templateFallbackUsed: false,
      }),
    ]));
    expect(response.body.data[0].warnings).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'llm_failed' }),
    ]));
  });

  test('preview-tickets priority filter matches the priority the card shows (QA 10-15 #1)', async () => {
    await request(buildApp())
      .get('/api/notification-workflows/preview-tickets')
      .query({ priority: 'urgent' })
      .expect(200);

    const { where } = prismaMock.ticket.findMany.mock.calls[0][0];
    expect(where.AND).toEqual([
      {
        OR: [
          { assessedPriority: { equals: 'Urgent', mode: 'insensitive' } },
          {
            AND: [
              { OR: [{ assessedPriority: null }, { assessedPriority: '' }] },
              { priority: 4 },
            ],
          },
        ],
      },
    ]);
    // An assessed-Medium ticket whose FreshService number is 4 must not match.
    const matches = (ticket) => where.AND[0].OR.some((clause) => {
      if (clause.assessedPriority) {
        return String(ticket.assessedPriority || '').toLowerCase() === clause.assessedPriority.equals.toLowerCase();
      }
      return !ticket.assessedPriority && ticket.priority === 4;
    });
    expect(matches({ assessedPriority: 'Medium', priority: 4 })).toBe(false);
    expect(matches({ assessedPriority: 'Urgent', priority: 2 })).toBe(true);
    expect(matches({ assessedPriority: null, priority: 4 })).toBe(true);
    expect(matches({ assessedPriority: null, priority: 3 })).toBe(false);
  });

  test('preview-tickets takes origin, owner, age and noise filters and up to 50 per page (18 Oct 2026)', async () => {
    const response = await request(buildApp())
      .get('/api/notification-workflows/preview-tickets')
      .query({ origin: 'ticketpulse', assigned: 'unassigned', created: '7d', noise: 'hide', pageSize: 80 })
      .expect(200);

    const call = prismaMock.ticket.findMany.mock.calls[0][0];
    expect(call.take).toBe(50);
    expect(call.where.AND).toEqual(expect.arrayContaining([
      { origin: 'ticketpulse' },
      { assignedTechId: null },
      { isNoise: false },
      { createdAt: { gte: expect.any(Date) } },
    ]));
    const gte = call.where.AND.find((clause) => clause.createdAt).createdAt.gte;
    expect(Date.now() - gte.getTime()).toBeGreaterThan(6.9 * 24 * 3600 * 1000);
    expect(response.body.data.filters).toEqual(expect.objectContaining({
      origin: 'ticketpulse', assigned: 'unassigned', created: '7d', noise: 'hide',
    }));
    expect(response.body.data.items[0]).toEqual(expect.objectContaining({
      displayRef: expect.any(String),
      origin: expect.any(String),
    }));
  });

  test('preview-tickets ignores unknown filter values', async () => {
    await request(buildApp())
      .get('/api/notification-workflows/preview-tickets')
      .query({ origin: 'mars', assigned: 'maybe', created: '5y', noise: 'loud' })
      .expect(200);
    const { where } = prismaMock.ticket.findMany.mock.calls[0][0];
    expect(where.AND).toBeUndefined();
  });

  test('preview-tickets search reads TP-#### as a Ticket Pulse number and finds category / department', async () => {
    await request(buildApp())
      .get('/api/notification-workflows/preview-tickets')
      .query({ search: 'TP-10194' })
      .expect(200);
    let or = prismaMock.ticket.findMany.mock.calls[0][0].where.AND[0].OR;
    expect(or).toEqual(expect.arrayContaining([
      { AND: [{ origin: 'ticketpulse' }, { nativeNumber: 10194 }] },
    ]));
    expect(or.some((clause) => clause.freshserviceTicketId)).toBe(false);

    prismaMock.ticket.findMany.mockClear();
    await request(buildApp())
      .get('/api/notification-workflows/preview-tickets')
      .query({ search: '#247711' })
      .expect(200);
    or = prismaMock.ticket.findMany.mock.calls[0][0].where.AND[0].OR;
    expect(or).toEqual(expect.arrayContaining([{ freshserviceTicketId: BigInt(247711) }]));
    expect(or.some((clause) => clause.AND)).toBe(false);

    prismaMock.ticket.findMany.mockClear();
    await request(buildApp())
      .get('/api/notification-workflows/preview-tickets')
      .query({ search: 'Payroll' })
      .expect(200);
    or = prismaMock.ticket.findMany.mock.calls[0][0].where.AND[0].OR;
    expect(or).toEqual(expect.arrayContaining([
      { department: { contains: 'Payroll', mode: 'insensitive' } },
      { internalCategory: { is: { name: { contains: 'Payroll', mode: 'insensitive' } } } },
    ]));
  });

  test('preview-live returns the newest preview run with light step rows', async () => {
    prismaMock.notificationWorkflowRun.findFirst.mockResolvedValueOnce({
      id: 7001,
      status: 'running',
      startedAt: new Date('2026-10-18T10:00:00Z'),
      completedAt: null,
      durationMs: null,
      error: null,
      steps: [
        { id: 1, nodeId: 'trigger', nodeType: 'trigger', status: 'completed', startedAt: new Date('2026-10-18T10:00:00Z'), completedAt: new Date('2026-10-18T10:00:00Z'), durationMs: 2, error: null },
        { id: 2, nodeId: 'llm_1', nodeType: 'llm', status: 'running', startedAt: new Date('2026-10-18T10:00:01Z'), completedAt: null, durationMs: null, error: null },
      ],
    });
    const response = await request(buildApp())
      .get('/api/notification-workflows/preview-live')
      .query({ workflowId: 12, ticketId: 501, since: '2026-10-18T09:59:55Z' })
      .expect(200);

    const args = prismaMock.notificationWorkflowRun.findFirst.mock.calls[0][0];
    expect(args.where).toEqual(expect.objectContaining({
      workspaceId: 1,
      workflowId: 12,
      ticketId: 501,
      executionMode: 'preview',
      triggerSource: 'preview',
      startedAt: { gte: new Date('2026-10-18T09:59:55Z') },
    }));
    expect(args.select.steps.select.input).toBeUndefined();
    expect(args.select.steps.select.output).toBeUndefined();
    expect(response.body.data).toEqual(expect.objectContaining({
      runId: 7001,
      auditId: 'TP-NWF-7001',
      status: 'running',
    }));
    expect(response.body.data.steps.map((step) => [step.nodeId, step.status])).toEqual([
      ['trigger', 'completed'],
      ['llm_1', 'running'],
    ]);
  });

  test('preview-live answers an empty run before the preview has started', async () => {
    prismaMock.notificationWorkflowRun.findFirst.mockResolvedValueOnce(null);
    const response = await request(buildApp())
      .get('/api/notification-workflows/preview-live')
      .query({ workflowId: 12 })
      .expect(200);
    expect(response.body.data).toEqual(expect.objectContaining({ runId: null, steps: [] }));
  });

  test('audit run list returns slim rows: no event context, step payloads or e-mail bodies (QA 10-15)', async () => {
    repositoryMock.listAuditRuns.mockResolvedValueOnce([
      {
        id: 91,
        workspaceId: 1,
        workflowId: 12,
        workflowVersionId: 4,
        ticketId: 601,
        eventType: 'ticket.created',
        status: 'completed',
        triggerSource: 'freshservice_webhook',
        executionMode: 'live',
        startedAt: new Date('2026-10-14T20:10:00.000Z'),
        completedAt: new Date('2026-10-14T20:10:03.000Z'),
        workflow: {
          id: 12,
          name: 'Brisbane after-hours',
          key: 'ticket_created_brisbane_copy',
          triggerType: 'ticket.created',
          scheduleMode: 'after_hours',
        },
        ticket: {
          id: 601,
          origin: 'ticketpulse',
          nativeNumber: 10029,
          freshserviceTicketId: BigInt(247279),
          subject: 'Laptop will not start',
          requester: { department: 'Brisbane' },
        },
        steps: [
          {
            id: 1,
            nodeId: 'send',
            nodeType: 'send_email',
            status: 'completed',
            output: { skipped: true, reason: 'No recipient email address resolved', email: { html: '<p>big</p>' } },
          },
        ],
        deliveries: [
          {
            id: 5,
            status: 'mocked',
            notificationType: 'notification_workflow',
            toRecipients: ['priya.nair@example.com'],
            ccRecipients: [],
            bccRecipients: [],
            payload: { branding: { header: true } },
          },
        ],
        aiProviderAttempts: [],
      },
    ]);

    const response = await request(buildApp())
      .get('/api/notification-workflows/runs')
      .query({ search: '10029', eventType: 'ticket.created', triggerSource: 'freshservice_webhook' })
      .expect(200);

    // Search, event and source filters go to the database; nothing is dropped afterwards.
    expect(repositoryMock.listAuditRuns).toHaveBeenCalledWith(1, expect.objectContaining({
      search: '10029',
      eventType: 'ticket.created',
      triggerSource: 'freshservice_webhook',
      limit: 50,
      offset: 0,
    }));
    expect(response.body.data).toHaveLength(1);
    const row = response.body.data[0];
    expect(row).toEqual(expect.objectContaining({
      summary: true,
      auditId: 'TP-NWF-91',
      workflow: expect.objectContaining({ scheduleMode: 'after_hours', key: 'ticket_created_brisbane_copy' }),
      ticket: expect.objectContaining({
        displayRef: 'TP-10029',
        nativeNumber: 10029,
        freshserviceTicketId: '247279',
        department: 'Brisbane',
      }),
    }));
    expect(row.eventContext).toBeUndefined();
    expect(row.steps).toEqual([{ id: 1, nodeId: 'send', nodeType: 'send_email', status: 'completed' }]);
    expect(row.deliveries[0]).not.toHaveProperty('payload');
    expect(row.deliveries[0]).not.toHaveProperty('htmlBody');
    expect(row.deliveries[0].toRecipients).toEqual(['priya.nair@example.com']);
    // QA 10-15 #2: a send that found no recipient shows as a warning.
    expect(row.health).toEqual(expect.objectContaining({
      state: 'completed_with_warning',
      notSent: true,
      summary: 'Not sent: no recipient',
    }));
    expect(row.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'no_recipient', message: 'Not sent: no recipient' }),
    ]));
  });

  test('audit rendered e-mail uses the workflow version that ran, not the current definition (QA 10-15 #12)', async () => {
    prismaMock.notificationWorkflowRun.findFirst.mockResolvedValueOnce({
      id: 92,
      workspaceId: 1,
      workflowId: 12,
      workflowVersionId: 4,
      eventType: 'ticket.created',
      eventContext: { event: { type: 'ticket.created' } },
      workflow: {
        id: 12,
        workspaceId: 1,
        name: 'Ticket arrived',
        key: 'ticket_created_copy',
        triggerType: 'ticket.created',
        publishedVersion: 5,
        publishedDefinition: {
          metadata: { scheduleMode: 'standard' },
          nodes: [{ id: 'send', type: 'send_email', data: { includeHeader: true, headerBlockId: 99 } }],
        },
      },
      workflowVersion: {
        id: 4,
        version: 4,
        definition: {
          metadata: { scheduleMode: 'after_hours' },
          nodes: [{ id: 'send', type: 'send_email', data: { includeHeader: true, headerBlockId: 31 } }],
        },
      },
      ticket: { id: 601, assessedPriority: 'High', priority: 3 },
      steps: [
        {
          id: 1,
          nodeType: 'template_render',
          output: { email: { subject: 'We have your request', html: '<p>Thanks.</p>', text: 'Thanks.' } },
        },
        { id: 2, nodeId: 'send', nodeType: 'send_email', output: { skipped: true, reason: 'Mock delivery' } },
      ],
      deliveries: [],
    });

    await request(buildApp())
      .get('/api/notification-workflows/audits/TP-NWF-92/rendered-email')
      .expect(200);

    expect(prismaMock.notificationWorkflowRun.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({
        workflowVersion: { select: { id: true, version: true, definition: true } },
      }),
    }));
    expect(finalizeWorkflowSendEmailMock).toHaveBeenCalledWith(expect.objectContaining({
      nodeData: { includeHeader: true, headerBlockId: 31 },
      workflowScheduleMode: 'after_hours',
    }));
  });

  test('audit rendered e-mail falls back to the current definition when no version is pinned', async () => {
    prismaMock.notificationWorkflowRun.findFirst.mockResolvedValueOnce({
      id: 93,
      workspaceId: 1,
      workflowId: 12,
      workflowVersionId: null,
      workflowVersion: null,
      eventType: 'ticket.created',
      eventContext: { event: { type: 'ticket.created' } },
      workflow: {
        id: 12,
        workspaceId: 1,
        publishedDefinition: {
          metadata: { scheduleMode: 'standard' },
          nodes: [{ id: 'send', type: 'send_email', data: { headerBlockId: 99 } }],
        },
      },
      steps: [
        { id: 1, nodeType: 'template_render', output: { email: { subject: 'Hi', html: '<p>Hi</p>', text: 'Hi' } } },
        { id: 2, nodeId: 'send', nodeType: 'send_email', output: {} },
      ],
      deliveries: [],
    });

    await request(buildApp())
      .get('/api/notification-workflows/audits/TP-NWF-93/rendered-email')
      .expect(200);

    expect(finalizeWorkflowSendEmailMock).toHaveBeenCalledWith(expect.objectContaining({
      nodeData: { headerBlockId: 99 },
      workflowScheduleMode: 'standard',
    }));
  });

  test('audit detail loads the full run with ticket ref and schedule mode (QA 10-15)', async () => {
    prismaMock.notificationWorkflowRun.findFirst.mockResolvedValueOnce({
      id: 94,
      workspaceId: 1,
      workflowId: 12,
      eventType: 'ticket.created',
      status: 'completed',
      eventContext: { ticket: { subject: 'Laptop will not start' } },
      workflow: { id: 12, name: 'Brisbane variant', key: 'ticket_created_brisbane_copy', triggerType: 'ticket.created' },
      ticket: { id: 601, origin: 'ticketpulse', nativeNumber: 1042, freshserviceTicketId: BigInt(250001), subject: 'Laptop will not start' },
      steps: [],
      deliveries: [],
      aiProviderAttempts: [],
    });
    repositoryMock.attachWorkflowScheduleModes.mockImplementationOnce(async (runs) => runs.map((run) => ({
      ...run,
      workflow: { ...run.workflow, scheduleMode: 'after_hours' },
    })));

    const response = await request(buildApp())
      .get('/api/notification-workflows/audits/TP-NWF-94')
      .expect(200);

    const args = prismaMock.notificationWorkflowRun.findFirst.mock.calls[0][0];
    expect(args.include.aiProviderAttempts).toEqual({ orderBy: { startedAt: 'asc' } });
    expect(args.include.ticket.select).toEqual(expect.objectContaining({ nativeNumber: true, origin: true }));
    expect(response.body.data.workflow.scheduleMode).toBe('after_hours');
    expect(response.body.data.ticket.displayRef).toBe('TP-1042');
  });

  test('context-preview accepts an internal Ticket Pulse ticket ID', async () => {
    const response = await request(buildApp())
      .post('/api/notification-workflows/llm-tools/context-preview')
      .send({ ticketId: 501, workflowId: 7 })
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(prismaMock.ticket.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: 501,
        workspaceId: 1,
      },
    }));
    expect(buildNotificationLlmContextMock).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 1,
      workflow: expect.objectContaining({ id: 7 }),
      policyOverride: expect.objectContaining({ mode: 'context_only' }),
    }));
  });

  test('context-preview accepts a FreshService ticket number', async () => {
    const response = await request(buildApp())
      .post('/api/notification-workflows/llm-tools/context-preview')
      .send({ freshserviceTicketId: '225001', workflowId: 7 })
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(prismaMock.ticket.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        freshserviceTicketId: BigInt(225001),
        workspaceId: 1,
      },
    }));
  });

  test('context-preview rejects tickets outside the selected workspace', async () => {
    prismaMock.ticket.findFirst.mockResolvedValueOnce(null);

    const response = await request(buildApp(2))
      .post('/api/notification-workflows/llm-tools/context-preview')
      .send({ freshserviceTicketId: '225001', workflowId: 7 })
      .expect(404);

    expect(response.body.message).toBe('Context preview ticket not found in this workspace');
    expect(prismaMock.ticket.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        freshserviceTicketId: BigInt(225001),
        workspaceId: 2,
      },
    }));
  });

  test('test-email sends the displayed preview body when an audit id is present', async () => {
    prismaMock.notificationWorkflowRun.findFirst.mockResolvedValueOnce({
      id: 295,
      workspaceId: 1,
      workflowId: 7,
      eventType: 'ticket.created',
      ticketId: 501,
      eventContext: {
        event: { type: 'ticket.created' },
        availability: { isBusinessHours: false, isAfterHours: true },
      },
      workflow: {
        id: 7,
        workspaceId: 1,
        name: 'Ticket arrived after-hours / holiday',
        key: 'ticket_created_after_hours',
        triggerType: 'ticket.created',
        publishedVersion: 1,
        publishedDefinition: {
          metadata: { scheduleMode: 'after_hours' },
          nodes: [
            {
              id: 'send',
              type: 'send_email',
              data: {
                appendPublicStatusLink: true,
                appendAfterHoursSupportLink: true,
              },
            },
          ],
        },
      },
      steps: [
        {
          id: 951,
          nodeId: 'template',
          nodeType: 'template_render',
          output: {
            email: {
              subject: 'Ticket #225574 received',
              html: '<p>We received it.</p><div>Helpful ticket links</div>',
              text: 'We received it.\n\nHelpful ticket links',
            },
          },
        },
        {
          id: 952,
          nodeId: 'send',
          nodeType: 'send_email',
          output: { skipped: true, reason: 'Mock delivery' },
        },
      ],
      deliveries: [],
    });

    const response = await request(buildApp())
      .post('/api/notification-workflows/test-email')
      .send({
        workflowId: 7,
        ticketId: 501,
        previewRunId: 'TP-NWF-295',
        auditId: 'TP-NWF-295',
        subject: 'Ticket #225574 received',
        html: '<p>We received it.</p><div>Need immediate after-hours support?</div>',
        text: 'We received it.\n\nNeed immediate after-hours support?',
      })
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(finalizeWorkflowSendEmailMock).not.toHaveBeenCalled();
    expect(prismaMock.notificationDelivery.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        workflowRunId: 295,
        workflowStepRunId: 952,
        ticketId: 501,
        recipient: 'admin@example.com',
        subject: '[TEST] Ticket #225574 received',
        htmlBody: expect.stringContaining('Need immediate after-hours support?'),
        textBody: expect.stringContaining('Need immediate after-hours support?'),
        payload: expect.objectContaining({
          previewRunTest: true,
          auditId: 'TP-NWF-295',
        }),
      }),
    }));
    const createdDelivery = prismaMock.notificationDelivery.create.mock.calls[0][0].data;
    expect(createdDelivery.htmlBody).not.toContain('Helpful ticket links');
  });

  test('sends a test email from a mock audit run even when no delivery row was created', async () => {
    finalizeWorkflowSendEmailMock.mockResolvedValueOnce({
      subject: 'Ticket #225001 received',
      html: '<p>We received it.</p><div>Helpful ticket links</div><div>Request immediate support</div>',
      text: 'We received it.\n\nHelpful ticket links\n\nRequest immediate support',
      actionLinks: {
        publicStatus: { applied: true },
        afterHoursSupport: { applied: true },
      },
    });
    prismaMock.notificationWorkflowRun.findFirst.mockResolvedValueOnce({
      id: 77,
      workspaceId: 1,
      workflowId: 7,
      eventType: 'ticket.created',
      eventContext: {
        event: { type: 'ticket.created' },
        availability: { isBusinessHours: false, isAfterHours: true },
        publicStatusUrl: 'https://ticketpulse.example/status',
        afterHoursSupport: { immediateSupportUrl: 'https://ticketpulse.example/escalate' },
      },
      workflow: {
        id: 7,
        workspaceId: 1,
        name: 'Ticket arrived after-hours / holiday',
        key: 'ticket_created_after_hours',
        triggerType: 'ticket.created',
        publishedVersion: 1,
        publishedDefinition: {
          metadata: { scheduleMode: 'after_hours' },
          nodes: [
            {
              id: 'send',
              type: 'send_email',
              data: {
                appendPublicStatusLink: true,
                appendAfterHoursSupportLink: true,
              },
            },
          ],
        },
      },
      ticket: {
        id: 501,
        assessedPriority: 'High',
        priority: 3,
      },
      steps: [
        {
          id: 701,
          nodeType: 'recipient_resolver',
          output: { recipients: { to: [], cc: [], bcc: [] } },
        },
        {
          id: 702,
          nodeType: 'template_render',
          output: {
            email: {
              subject: 'Ticket #225001 received',
              html: '<p>We received it.</p>',
              text: 'We received it.',
            },
          },
        },
        {
          id: 703,
          nodeId: 'send',
          nodeType: 'send_email',
          output: { skipped: true, reason: 'No recipient email address resolved' },
        },
      ],
      deliveries: [],
    });

    const response = await request(buildApp())
      .post('/api/notification-workflows/audits/TP-NWF-77/send-test-email')
      .send({})
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.data.sentTo).toBe('admin@example.com');
    expect(finalizeWorkflowSendEmailMock).toHaveBeenCalledWith(expect.objectContaining({
      eventContext: expect.objectContaining({
        publicStatusUrl: 'https://ticketpulse.example/status',
      }),
      nodeData: expect.objectContaining({
        appendPublicStatusLink: true,
        appendAfterHoursSupportLink: true,
      }),
      workflowScheduleMode: 'after_hours',
    }));
    expect(prismaMock.notificationDelivery.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        workflowRunId: 77,
        workflowStepRunId: 703,
        ticketId: 501,
        recipient: 'admin@example.com',
        toRecipients: ['admin@example.com'],
        notificationType: 'notification_workflow_test_email',
        subject: '[TEST] Ticket #225001 received',
        htmlBody: expect.stringContaining('Helpful ticket links'),
        payload: expect.objectContaining({
          mockAuditReplay: true,
          auditId: 'TP-NWF-77',
        }),
      }),
    }));
    expect(processDeliveryMock).toHaveBeenCalledWith(expect.objectContaining({
      id: 900,
      recipient: 'admin@example.com',
    }));
  });

  test('replays mock audit test email with finalized header and footer content', async () => {
    finalizeWorkflowSendEmailMock.mockResolvedValueOnce({
      subject: 'Ticket #225001 received',
      html: '<div class="tp-header">Workspace header</div><p>We received it.</p><div class="tp-footer">Alternate footer</div>',
      text: 'Workspace header\n\nWe received it.\n\nAlternate footer',
      branding: {
        header: {
          requested: true,
          applied: true,
          blockId: 31,
          blockName: 'Workspace header',
        },
        footer: {
          requested: true,
          applied: true,
          blockId: 41,
          blockName: 'Alternate footer',
        },
      },
    });
    prismaMock.notificationWorkflowRun.findFirst.mockResolvedValueOnce({
      id: 78,
      workspaceId: 1,
      workflowId: 7,
      eventType: 'ticket.created',
      eventContext: {
        event: { type: 'ticket.created' },
        availability: { isBusinessHours: false, isAfterHours: true },
      },
      workflow: {
        id: 7,
        workspaceId: 1,
        name: 'Ticket arrived after-hours / holiday',
        key: 'ticket_created_after_hours',
        triggerType: 'ticket.created',
        publishedVersion: 1,
        publishedDefinition: {
          metadata: { scheduleMode: 'after_hours' },
          nodes: [
            {
              id: 'send',
              type: 'send_email',
              data: {
                includeHeader: true,
                headerBlockId: 31,
                includeFooter: true,
                footerBlockId: 41,
              },
            },
          ],
        },
      },
      ticket: {
        id: 501,
        assessedPriority: 'High',
        priority: 3,
      },
      steps: [
        {
          id: 801,
          nodeType: 'recipient_resolver',
          output: { recipients: { to: ['requester@example.com'], cc: [], bcc: [] } },
        },
        {
          id: 802,
          nodeType: 'template_render',
          output: {
            email: {
              subject: 'Ticket #225001 received',
              html: '<p>We received it.</p>',
              text: 'We received it.',
            },
          },
        },
        {
          id: 803,
          nodeId: 'send',
          nodeType: 'send_email',
          output: { skipped: true, reason: 'Mock delivery' },
        },
      ],
      deliveries: [],
    });

    const response = await request(buildApp())
      .post('/api/notification-workflows/audits/TP-NWF-78/send-test-email')
      .send({})
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(finalizeWorkflowSendEmailMock).toHaveBeenCalledWith(expect.objectContaining({
      nodeData: expect.objectContaining({
        includeHeader: true,
        headerBlockId: 31,
        includeFooter: true,
        footerBlockId: 41,
      }),
      workflowScheduleMode: 'after_hours',
    }));
    expect(prismaMock.notificationDelivery.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        workflowRunId: 78,
        workflowStepRunId: 803,
        ticketId: 501,
        recipient: 'admin@example.com',
        subject: '[TEST] Ticket #225001 received',
        htmlBody: expect.stringContaining('Workspace header'),
        textBody: expect.stringContaining('Alternate footer'),
        payload: expect.objectContaining({
          mockAuditReplay: true,
          auditId: 'TP-NWF-78',
          originalRecipients: expect.objectContaining({
            to: ['requester@example.com'],
          }),
        }),
      }),
    }));
    const createdDelivery = prismaMock.notificationDelivery.create.mock.calls[0][0].data;
    expect(createdDelivery.htmlBody).toContain('We received it.');
    expect(createdDelivery.htmlBody).toContain('Alternate footer');
    expect(createdDelivery.htmlBody.indexOf('Workspace header')).toBeLessThan(createdDelivery.htmlBody.indexOf('We received it.'));
    expect(createdDelivery.htmlBody.indexOf('We received it.')).toBeLessThan(createdDelivery.htmlBody.indexOf('Alternate footer'));
  });
});

// Phase 8c: the condition-fields catalog resolves dynamicOptions per
// workspace — ticket.status serves the status registry, statusBase stays the
// canonical 4.
describe('GET /condition-fields', () => {
  afterEach(async () => {
    delete prismaMock.ticketStatusDefinition;
    const { invalidateStatusCache } = await import('../src/services/statusService.js');
    invalidateStatusCache();
  });

  test('ticket.status options come from the workspace status registry', async () => {
    prismaMock.ticketStatusDefinition = {
      findMany: jest.fn().mockResolvedValue([
        { id: 1, workspaceId: 1, name: 'Open', baseStatus: 'Open', sortOrder: 0, isSystem: true, isActive: true },
        { id: 2, workspaceId: 1, name: 'Pending', baseStatus: 'Pending', sortOrder: 1, isSystem: true, isActive: true },
        { id: 3, workspaceId: 1, name: 'Resolved', baseStatus: 'Resolved', sortOrder: 2, isSystem: true, isActive: true },
        { id: 4, workspaceId: 1, name: 'Closed', baseStatus: 'Closed', sortOrder: 3, isSystem: true, isActive: true },
        { id: 5, workspaceId: 1, name: 'Needs Rework', baseStatus: 'Pending', sortOrder: 4, isSystem: false, isActive: true },
      ]),
    };
    const { invalidateStatusCache } = await import('../src/services/statusService.js');
    invalidateStatusCache();

    const response = await request(buildApp(1))
      .get('/api/notification-workflows/condition-fields')
      .expect(200);

    const byValue = Object.fromEntries(response.body.data.map((f) => [f.value, f]));
    expect(byValue['ticket.status'].options).toEqual(['Open', 'Pending', 'Resolved', 'Closed', 'Needs Rework']);
    expect(byValue['ticket.status'].type).toBe('enum');
    expect(byValue['ticket.statusBase'].options).toEqual(['Open', 'Pending', 'Resolved', 'Closed']);
    expect(byValue['ticket.subject'].type).toBe('string');
    expect(byValue['ticket.subject'].options).toBeUndefined();
  });

  test('registry fallback serves the canonical 4 (pre-seed workspace / mocked prisma)', async () => {
    const response = await request(buildApp(2))
      .get('/api/notification-workflows/condition-fields')
      .expect(200);

    const status = response.body.data.find((f) => f.value === 'ticket.status');
    expect(status.options).toEqual(['Open', 'Pending', 'Resolved', 'Closed']);
  });

  // FR 08-05 Phase 1b: the catalog appends the workspace's custom fields TYPED
  // from their definitions — the builder renders number/date/boolean operators
  // and select options from these entries.
  test('custom fields are served typed from their definitions', async () => {
    prismaMock.customFieldDefinition = {
      findMany: jest.fn().mockResolvedValue([
        { id: 1, workspaceId: 1, key: 'budget', label: 'Budget', type: 'number', options: [], isActive: true },
        { id: 2, workspaceId: 1, key: 'kickoff_date', label: 'Kickoff Date', type: 'date', options: [], isActive: true },
        { id: 3, workspaceId: 1, key: 'is_billable', label: 'Is Billable', type: 'boolean', options: [], isActive: true },
        { id: 4, workspaceId: 1, key: 'tier', label: 'Tier', type: 'select', options: ['Gold', 'Silver'], isActive: true },
        { id: 5, workspaceId: 1, key: 'client_name', label: 'Client Name', type: 'text', options: [], isActive: true },
      ]),
    };
    try {
      const response = await request(buildApp(1))
        .get('/api/notification-workflows/condition-fields')
        .expect(200);

      const byValue = Object.fromEntries(response.body.data.map((f) => [f.value, f]));
      expect(byValue['custom:budget']).toEqual({ value: 'custom:budget', label: 'Custom: Budget', type: 'number' });
      expect(byValue['custom:kickoff_date'].type).toBe('date');
      expect(byValue['custom:is_billable'].type).toBe('boolean');
      expect(byValue['custom:tier']).toEqual(expect.objectContaining({ type: 'enum', options: ['Gold', 'Silver'] }));
      expect(byValue['custom:client_name'].type).toBe('string');
    } finally {
      delete prismaMock.customFieldDefinition;
    }
  });

  // 14 Oct 2026: free-text fields get this workspace's real values so "is any
  // of" can be a tick list; the field stays free text.
  test('categories, subcategories, tags and agents are served as options', async () => {
    prismaMock.competencyCategory = {
      findMany: jest.fn(({ where }) => Promise.resolve(where.parentId === null
        ? [{ name: 'Hardware' }, { name: 'Accounts' }]
        : [{ name: 'Laptop' }, { name: 'Laptop' }, { name: 'MFA' }])),
    };
    prismaMock.ticketTag = { findMany: jest.fn().mockResolvedValue([{ name: 'vip' }]) };
    prismaMock.technician = { findMany: jest.fn().mockResolvedValue([{ name: 'Dana', email: 'dana@example.com' }]) };
    try {
      const response = await request(buildApp(1)).get('/api/notification-workflows/condition-fields').expect(200);
      const byValue = Object.fromEntries(response.body.data.map((f) => [f.value, f]));
      expect(byValue['ticket.internalCategory']).toEqual(expect.objectContaining({ type: 'string', options: ['Hardware', 'Accounts'] }));
      expect(byValue['ticket.internalSubcategory'].options).toEqual(['Laptop', 'MFA']);
      expect(byValue['ticket.tags']).toEqual(expect.objectContaining({ type: 'list', options: ['vip'] }));
      expect(byValue['assignedAgent.name'].options).toEqual(['Dana']);
      expect(byValue['assignedAgent.email'].options).toEqual(['dana@example.com']);
      expect(prismaMock.technician.findMany.mock.calls[0][0].where).toEqual({ workspaceId: 1, isActive: true });
    } finally {
      delete prismaMock.competencyCategory;
      delete prismaMock.ticketTag;
      delete prismaMock.technician;
    }
  });

  test('without those tables (or on a failure) the fields stay plain free text', async () => {
    const response = await request(buildApp(1)).get('/api/notification-workflows/condition-fields').expect(200);
    const category = response.body.data.find((f) => f.value === 'ticket.internalCategory');
    expect(category).toEqual({ value: 'ticket.internalCategory', label: 'Category', type: 'string' });
  });

  test('a failing custom-field lookup never breaks the static catalog', async () => {
    prismaMock.customFieldDefinition = { findMany: jest.fn().mockRejectedValue(new Error('db down')) };
    try {
      const response = await request(buildApp(1))
        .get('/api/notification-workflows/condition-fields')
        .expect(200);
      expect(response.body.data.some((f) => f.value === 'ticket.status')).toBe(true);
      expect(response.body.data.some((f) => String(f.value).startsWith('custom:'))).toBe(false);
    } finally {
      delete prismaMock.customFieldDefinition;
    }
  });
});

// Duplicate-reminder guard (Pending Response build, 23 Sep 2026): while
// FreshService runs a workspace's pending-response reminders, a LIVE Ticket
// Pulse requester-silence workflow would email the same people twice.
describe('duplicateReminderWarning', () => {
  const live = { isEnabled: true, mockModeEnabled: false, triggerType: 'ticket.requester_silent_for' };
  beforeEach(() => {
    prismaMock.ticketStatusDefinition = { findFirst: jest.fn().mockResolvedValue({ name: 'Pending Response' }) };
  });

  test('warns for a live requester-silence workflow where a status is bound to FreshService', async () => {
    await expect(duplicateReminderWarning(1, live)).resolves.toMatch(/FreshService already sends pending-response reminders/);
  });

  test('no warning when observe-only, disabled, another trigger, or nothing bound', async () => {
    await expect(duplicateReminderWarning(1, { ...live, mockModeEnabled: true })).resolves.toBeNull();
    await expect(duplicateReminderWarning(1, { ...live, isEnabled: false })).resolves.toBeNull();
    await expect(duplicateReminderWarning(1, { ...live, triggerType: 'ticket.created' })).resolves.toBeNull();
    prismaMock.ticketStatusDefinition.findFirst.mockResolvedValue(null);
    await expect(duplicateReminderWarning(1, live)).resolves.toBeNull();
  });
});

// QA 10-05 #5: Preview kept its own copy of the ticket fields and it fell
// behind live runs — "Ticket source is Email" was false in every preview.
describe('buildPreviewEventContext mirrors the live ticket context', () => {
  const TICKET = {
    id: 61708, workspaceId: 1, workspace: { id: 1, name: 'IT', defaultTimezone: 'America/Vancouver' },
    freshserviceTicketId: 245533n, origin: 'freshservice', nativeNumber: null,
    subject: 'Laptop camera stopped working', descriptionText: 'cannot be found', status: 'Open', priority: 2,
    source: 1, impact: 2, urgency: 1, ticketType: 'Incident', groupId: 1000210021n,
    customFields: { source_request_type: 'Proposal Setup' },
    tagLinks: [{ tag: { name: 'VIP' } }],
    isNoise: false, createdAt: new Date('2026-10-05T16:00:00Z'), dueBy: new Date('2026-10-06T16:00:00Z'),
    requester: { id: 9, name: 'Alma Ornes', email: 'alma@example.com' },
    assignedTech: { id: 4, name: 'Reza Zaim', email: 'rzaim@example.com' },
  };

  test('a preview ticket carries source, tags, custom fields, type, group and due date like a live run', async () => {
    const ctx = await buildPreviewEventContext({ ticket: TICKET, triggerType: 'ticket.assigned' });
    expect(ctx.event).toMatchObject({ type: 'ticket.assigned', source: 'preview' });
    expect(ctx.ticket).toMatchObject({
      id: 61708,
      displayRef: '#245533',
      source: 1,
      sourceLabel: 'Email',
      createdVia: 'freshservice_sync',
      impact: 2,
      urgency: 1,
      ticketType: 'Incident',
      groupId: '1000210021',
      customFields: { source_request_type: 'Proposal Setup' },
      tags: ['vip'],
      isNoise: false,
    });
    expect(ctx.ticket.dueBy).toBeTruthy();
  });

  test('"Ticket source is Email" passes on that preview ticket', async () => {
    const { compileConditionGroup } = await import('../src/services/notificationConditionModel.js');
    const { default: jsonLogic } = await import('json-logic-js');
    const ctx = await buildPreviewEventContext({ ticket: TICKET, triggerType: 'ticket.assigned' });
    const rule = compileConditionGroup({ logic: 'all', conditions: [{ field: 'ticket.sourceLabel', operator: 'is', value: 'Email' }] });
    expect(jsonLogic.apply(rule, ctx)).toBe(true);
  });
});

// QA 11-05b #1: the list, a workflow and the save/publish answers carry the
// draft state from the repository; a failure there never breaks them.
describe('workflow draft state on the list (QA 11-05b #1)', () => {
  const rows = [{ id: 1, name: 'Ticket arrived' }, { id: 2, name: 'Reopen' }];
  beforeEach(() => {
    jest.clearAllMocks();
    repositoryMock.listWorkflows.mockResolvedValue(rows);
  });
  afterEach(() => { delete repositoryMock.withDraftState; });

  test('GET / adds hasUnpublishedChanges per row', async () => {
    repositoryMock.withDraftState = jest.fn(async (list) => list.map((w) => ({ ...w, hasUnpublishedChanges: w.id === 2, draftState: w.id === 2 ? 'unpublished' : null })));
    const response = await request(buildApp()).get('/api/notification-workflows').expect(200);
    expect(response.body.data.map((w) => [w.id, w.hasUnpublishedChanges])).toEqual([[1, false], [2, true]]);
    expect(response.body.data[1].draftState).toBe('unpublished');
  });

  test('a failing draft-state read leaves the list as it was', async () => {
    repositoryMock.withDraftState = jest.fn(async () => { throw new Error('boom'); });
    const response = await request(buildApp()).get('/api/notification-workflows').expect(200);
    expect(response.body.data.map((w) => w.id)).toEqual([1, 2]);
    expect(response.body.data[0]).not.toHaveProperty('hasUnpublishedChanges');
  });

  test('GET /:id and PUT /:id/draft carry it too', async () => {
    repositoryMock.withDraftState = jest.fn(async (w) => ({ ...w, hasUnpublishedChanges: true, draftSavedBy: 'admin@example.com' }));
    repositoryMock.getWorkflow.mockResolvedValue({ id: 2, name: 'Reopen' });
    repositoryMock.saveDraft.mockResolvedValue({ id: 2, name: 'Reopen' });
    const one = await request(buildApp()).get('/api/notification-workflows/2').expect(200);
    expect(one.body.data).toMatchObject({ id: 2, hasUnpublishedChanges: true });
    const saved = await request(buildApp()).put('/api/notification-workflows/2/draft').send({ definition: {} }).expect(200);
    expect(saved.body.data).toMatchObject({ id: 2, hasUnpublishedChanges: true, draftSavedBy: 'admin@example.com' });
  });
});
