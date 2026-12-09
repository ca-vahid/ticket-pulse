import { jest } from '@jest/globals';

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  ticket: { create: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn(), count: jest.fn(), findMany: jest.fn(), groupBy: jest.fn() },
  competencyCategory: { findFirst: jest.fn(), findMany: jest.fn() },
  group: { findFirst: jest.fn(), findMany: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  requester: { findUnique: jest.fn() },
  ticketAssignmentEpisode: { create: jest.fn(), updateMany: jest.fn() },
  ticketThreadEntry: { create: jest.fn() },
  notificationDelivery: { create: jest.fn() },
  ticketActivity: { findMany: jest.fn() },
  // Per-workspace type registry (ticket-types plan): IT-style vocabulary.
  ticketTypeDefinition: {
    findMany: jest.fn().mockResolvedValue([
      { id: 1, workspaceId: 1, name: 'Incident', aliases: ['incident', 'issue'], isActive: true, aiAssignable: true, isDefault: true, fsTypeValue: 'Incident', sortOrder: 0 },
      { id: 2, workspaceId: 1, name: 'Service Request', aliases: ['service request', 'sr'], isActive: true, aiAssignable: true, isDefault: false, fsTypeValue: 'Service Request', sortOrder: 1 },
    ]),
  },
  // Per-workspace status registry (Phase 8a): canonical 4 by default;
  // custom-status tests override + invalidate the statusService cache.
  ticketStatusDefinition: {
    findMany: jest.fn().mockResolvedValue([
      { id: 1, workspaceId: 1, name: 'Open', baseStatus: 'Open', color: 'blue', sortOrder: 0, isSystem: true, isActive: true },
      { id: 2, workspaceId: 1, name: 'Pending', baseStatus: 'Pending', color: 'amber', sortOrder: 1, isSystem: true, isActive: true },
      { id: 3, workspaceId: 1, name: 'Resolved', baseStatus: 'Resolved', color: 'emerald', sortOrder: 2, isSystem: true, isActive: true },
      { id: 4, workspaceId: 1, name: 'Closed', baseStatus: 'Closed', color: 'slate', sortOrder: 3, isSystem: true, isActive: true },
    ]),
  },
  slaPolicy: { findFirst: jest.fn() },
  assignmentPipelineRun: { findFirst: jest.fn() },
  // Per-user email signatures (Phase D): default = no signature row.
  userEmailSignature: { findUnique: jest.fn() },
  $queryRaw: jest.fn(),
};
const noiseRuleServiceMock = { evaluate: jest.fn() };
const ticketActivityRepositoryMock = { create: jest.fn() };
const ticketThreadRepositoryMock = { listForTicket: jest.fn() };
const lifecycleMock = { emitTicketLifecycleNotifications: jest.fn(), emitTicketEvent: jest.fn().mockResolvedValue({ status: 'completed' }) };
const requesterRepositoryMock = { findByEmail: jest.fn(), createNative: jest.fn() };
const sendgridMock = { sendEmail: jest.fn() };
const sseBroadcastMock = jest.fn();
const runPipelineMock = jest.fn();
const fsClientMock = {
  createReply: jest.fn(),
  addNote: jest.fn(),
  updateTicketFields: jest.fn(),
  getTicket: jest.fn(),
  fetchRequester: jest.fn(),
};
const mirrorServiceMock = {
  enqueueTicketCreate: jest.fn().mockResolvedValue({ id: 1 }),
  enqueueFieldSync: jest.fn().mockResolvedValue({ id: 2 }),
  enqueueThreadEntry: jest.fn().mockResolvedValue({ id: 3 }),
  getClient: jest.fn().mockResolvedValue(fsClientMock),
  getInteractiveClient: jest.fn().mockResolvedValue(fsClientMock),
  resolveDepartmentId: jest.fn(),
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({ default: noiseRuleServiceMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: ticketActivityRepositoryMock }));
jest.unstable_mockModule('../src/services/ticketThreadRepository.js', () => ({ default: ticketThreadRepositoryMock }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ default: lifecycleMock }));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: requesterRepositoryMock }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({ default: sendgridMock }));
// Graph mailbox lane (Phase MB-1): off by default so the legacy SendGrid
// assertions hold; individual tests arm isConfigured + a mailbox connection.
const graphMailClientMock = { isConfigured: jest.fn(() => false), sendMailAsMailbox: jest.fn() };
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({ default: graphMailClientMock }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({
  default: {},
  sseManager: { broadcast: sseBroadcastMock },
}));
jest.unstable_mockModule('../src/services/assignmentPipelineService.js', () => ({
  default: { runPipeline: runPipelineMock },
}));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({
  default: { getUserProfile: jest.fn().mockResolvedValue(null) },
}));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({
  default: mirrorServiceMock,
}));
// Attachment storage (Phase CC attachment tests): "configured", accepts any
// upload, returns a stored row so the reply path can build mailable copies.
const attachmentServiceMock = {
  isConfigured: jest.fn(() => true),
  validateUpload: jest.fn(),
  upload: jest.fn(async ({ fileName, contentType }) => ({ id: 77, fileName, contentType })),
  ingestForFsTicket: jest.fn(async () => ({ ingested: 0 })),
};
jest.unstable_mockModule('../src/services/attachmentService.js', () => ({
  default: attachmentServiceMock,
  MAX_ATTACHMENT_BYTES: 100 * 1024 * 1024,
  MAX_ATTACHMENTS_PER_TICKET: 20,
}));

const { default: ticketService, deriveQueueState, deriveStateChip, parseDateRange, FIRST_RESPONSE_TRACKED, describeOversizeBody, extractInlineImages, MAX_BODY_CHARS, forwardBlockHtml } = await import('../src/services/ticketService.js');
const { invalidateStatusCache } = await import('../src/services/statusService.js');
const { ValidationError, ExternalAPIError } = await import('../src/utils/errors.js');

const actor = { email: 'coord@example.com', name: 'Cora Coordinator', role: 'viewer', technicianId: null, kind: 'member' };

function armCreateDefaults() {
  prismaMock.workspace.findUnique.mockResolvedValue({
    id: 1, name: 'IT', isActive: true, nativeTicketingEnabled: true,
  });
  requesterRepositoryMock.findByEmail.mockResolvedValue({
    id: 40, name: 'Rita Requester', email: 'rita@example.com', department: 'Finance', freshserviceId: null,
  });
  noiseRuleServiceMock.evaluate.mockResolvedValue({ isNoise: false, ruleId: null });
  prismaMock.$queryRaw.mockResolvedValue([{ nextval: 1042 }]);
  prismaMock.ticket.create.mockImplementation(({ data }) => Promise.resolve({
    id: 501,
    ...data,
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
    assignedTech: data.assignedTechId ? { id: data.assignedTechId, name: 'Terry Tech' } : null,
    internalCategory: null,
    internalSubcategory: null,
  }));
  prismaMock.ticketAssignmentEpisode.create.mockResolvedValue({ id: 1 });
  prismaMock.ticketAssignmentEpisode.updateMany.mockResolvedValue({ count: 0 });
  ticketActivityRepositoryMock.create.mockResolvedValue({});
  lifecycleMock.emitTicketLifecycleNotifications.mockResolvedValue({ status: 'completed' });
  runPipelineMock.mockResolvedValue({ id: 900 });
}

describe('ticketService.createTicket', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    armCreateDefaults();
  });

  test('creates a TP-born ticket with native number, fires lifecycle events and AI triage', async () => {
    const result = await ticketService.createTicket(1, {
      subject: 'Laptop will not boot',
      description: '<p>Screen stays black</p>',
      priority: 3,
      requesterEmail: 'rita@example.com',
    }, actor);

    expect(prismaMock.ticket.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        origin: 'ticketpulse',
        nativeNumber: 1042,
        freshserviceTicketId: null,
        mirrorState: 'pending',
        status: 'Open',
        priority: 3,
        requesterId: 40,
        lastIngestSource: 'ticketpulse_native',
      }),
    }));
    expect(result.displayRef).toBe('TP-1042');
    expect(lifecycleMock.emitTicketLifecycleNotifications).toHaveBeenCalledWith(expect.objectContaining({
      existingTicket: null,
      source: 'ticketpulse_native',
      allowNotificationWorkflows: true,
    }));
    expect(runPipelineMock).toHaveBeenCalledWith(501, 1, 'app_native');
    expect(sseBroadcastMock).toHaveBeenCalledWith('ticket-change', expect.objectContaining({ action: 'created' }), 1);
    expect(mirrorServiceMock.enqueueTicketCreate).toHaveBeenCalledWith(expect.objectContaining({ id: 501 }));
    expect(result.triage.queued).toBe(true);
  });

  test('a picture pasted into the description becomes an attachment instead of breaking the size limit', async () => {
    const big = 'A'.repeat(160000);
    await ticketService.createTicket(1, {
      subject: 'Screen shows an error',
      description: `<p>See below</p><img src="data:image/png;base64,${big}">`,
      requesterEmail: 'rita@example.com',
    }, actor, { liftPastedImages: true });

    const stored = prismaMock.ticket.create.mock.calls[0][0].data.description;
    expect(stored).toContain('[Pasted image attached: pasted-image-1.png]');
    expect(stored).not.toContain('data:image');
    expect(attachmentServiceMock.upload).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: 501, fileName: 'pasted-image-1.png', contentType: 'image/png',
    }));
  });

  test('keeps the description as sent when attachment storage is not configured', async () => {
    attachmentServiceMock.isConfigured.mockReturnValueOnce(false);
    await ticketService.createTicket(1, {
      subject: 'Small pasted icon',
      description: '<p>Hi</p><img src="data:image/png;base64,AAAA">',
      requesterEmail: 'rita@example.com',
    }, actor, { liftPastedImages: true });

    expect(prismaMock.ticket.create.mock.calls[0][0].data.description).toContain('data:image/png');
    expect(attachmentServiceMock.upload).not.toHaveBeenCalled();
  });

  test('mail, API and automation intakes keep a pasted picture in the description', async () => {
    await ticketService.createTicket(1, {
      subject: 'Signature logo inline',
      description: '<p>Hi</p><img src="data:image/png;base64,AAAA">',
      requesterEmail: 'rita@example.com',
    }, actor);

    expect(prismaMock.ticket.create.mock.calls[0][0].data.description).toContain('data:image/png');
    expect(attachmentServiceMock.upload).not.toHaveBeenCalled();
  });

  test('refuses when native ticketing is disabled for the workspace', async () => {
    prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, name: 'IT', isActive: true, nativeTicketingEnabled: false });
    await expect(ticketService.createTicket(1, {
      subject: 'Laptop will not boot',
      requesterEmail: 'rita@example.com',
    }, actor)).rejects.toThrow(/not enabled/i);
  });

  test('requires a requester', async () => {
    await expect(ticketService.createTicket(1, { subject: 'No requester here' }, actor))
      .rejects.toThrow(ValidationError);
  });

  test('creates a TP-native requester (Entra-enriched, no FS id) when email is unknown', async () => {
    requesterRepositoryMock.findByEmail.mockResolvedValue(null);
    requesterRepositoryMock.createNative.mockResolvedValue({
      id: 41, name: 'New Person', email: 'new@example.com', department: null, freshserviceId: null,
    });

    await ticketService.createTicket(1, {
      subject: 'Access to shared drive',
      requesterEmail: 'new@example.com',
      requesterName: 'New Person',
    }, actor);

    expect(requesterRepositoryMock.createNative).toHaveBeenCalledWith(expect.objectContaining({
      email: 'new@example.com',
      name: 'New Person',
    }));
  });

  test('direct assignment at creation creates an episode and skips AI triage', async () => {
    prismaMock.technician.findFirst.mockResolvedValue({ id: 7, name: 'Terry Tech' });

    const result = await ticketService.createTicket(1, {
      subject: 'Phone setup for new hire',
      requesterEmail: 'rita@example.com',
      assignedTechId: 7,
    }, actor);

    expect(prismaMock.ticketAssignmentEpisode.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        technicianId: 7,
        startMethod: 'coordinator_assigned',
        startAssignedByName: 'Cora Coordinator',
      }),
    }));
    expect(runPipelineMock).not.toHaveBeenCalled();
    expect(result.triage.queued).toBe(false);
  });

  test('noise tickets skip AI triage', async () => {
    noiseRuleServiceMock.evaluate.mockResolvedValue({ isNoise: true, ruleId: 'rule-1' });
    await ticketService.createTicket(1, {
      subject: 'Automated alert: disk space',
      requesterEmail: 'rita@example.com',
    }, actor);
    expect(runPipelineMock).not.toHaveBeenCalled();
  });
});

describe('ticketService conversation + status + assignment', () => {
  const nativeTicket = {
    id: 501,
    workspaceId: 1,
    origin: 'ticketpulse',
    nativeNumber: 1042,
    freshserviceTicketId: null,
    subject: 'Laptop will not boot',
    status: 'Open',
    priority: 3,
    createdAt: new Date('2026-07-01T10:00:00Z'),
    assignedTechId: null,
    firstAssignedAt: null,
    firstPublicAgentReplyAt: null,
    resolutionTimeSeconds: null,
    resolvedAt: null,
    internalCategoryId: null,
    internalSubcategoryId: null,
    groupId: null,
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
    assignedTech: null,
    internalCategory: null,
    internalSubcategory: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({
      ...nativeTicket, ...data, requester: nativeTicket.requester, assignedTech: data.assignedTechId ? { id: data.assignedTechId, name: 'Terry Tech' } : null,
    }));
    prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9001, ...data }));
    prismaMock.notificationDelivery.create.mockResolvedValue({});
    prismaMock.ticketAssignmentEpisode.create.mockResolvedValue({ id: 2 });
    prismaMock.ticketAssignmentEpisode.updateMany.mockResolvedValue({ count: 1 });
    ticketActivityRepositoryMock.create.mockResolvedValue({});
    lifecycleMock.emitTicketLifecycleNotifications.mockResolvedValue({ status: 'completed' });
    sendgridMock.sendEmail.mockResolvedValue({ provider: 'sendgrid', providerMessageId: 'sg-1' });
  });

  test('addReply writes a public ticketpulse_user thread entry, emails the requester, stamps first reply', async () => {
    const { entry, email } = await ticketService.addReply(501, 1, { bodyText: 'We are on it!' }, actor);

    expect(prismaMock.ticketThreadEntry.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        source: 'ticketpulse_user',
        eventType: 'reply',
        authorType: 'agent',
        isPrivate: false,
        visibility: 'public',
        mirrorState: 'pending',
        externalEntryId: null,
      }),
    }));
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ firstPublicAgentReplyAt: expect.any(Date) }),
    }));
    expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: ['rita@example.com'],
      subject: expect.stringContaining('[TP-1042]'),
    }));
    expect(entry.eventType).toBe('reply');
    expect(email.sent).toBe(true);
  });

  // Mega 08-31 Phase MB-1b/1c/1g/1h: threading anchors + plus-address
  // Reply-To on the Graph lane; our own Message-ID on the SendGrid lane.
  describe('requester reply threading (Phase MB-1)', () => {
    beforeEach(() => {
      prismaMock.mailboxConnection = { findFirst: jest.fn().mockResolvedValue(null) };
      prismaMock.ticketThreadEntry.findMany = jest.fn().mockResolvedValue([
        { emailMessageId: '<newest@requester>' }, { emailMessageId: '<older@graph>' },
      ]);
      prismaMock.ticketThreadEntry.update = jest.fn().mockResolvedValue({});
      graphMailClientMock.isConfigured.mockReturnValue(false);
      graphMailClientMock.sendMailAsMailbox.mockReset();
    });
    afterEach(() => {
      delete prismaMock.mailboxConnection;
      delete prismaMock.ticketThreadEntry.findMany;
      delete prismaMock.ticketThreadEntry.update;
    });

    test('Graph lane: picker (primary first), Reply-To plus-address, In-Reply-To/References, Message-ID stored on the entry', async () => {
      prismaMock.mailboxConnection.findFirst.mockResolvedValue({ id: 3, address: 'patickets@bgcengineering.ca', isPrimary: true });
      graphMailClientMock.isConfigured.mockReturnValue(true);
      graphMailClientMock.sendMailAsMailbox.mockResolvedValue({ internetMessageId: '<graph-77@bgcengineering.ca>' });

      const { email } = await ticketService.addReply(501, 1, { bodyText: 'We are on it!' }, actor);

      expect(prismaMock.mailboxConnection.findFirst).toHaveBeenCalledWith({
        where: { workspaceId: 1, isEnabled: true, mode: { in: ['send', 'both'] } },
        orderBy: [{ isPrimary: 'desc' }, { id: 'asc' }],
      });
      expect(graphMailClientMock.sendMailAsMailbox).toHaveBeenCalledWith('patickets@bgcengineering.ca', expect.objectContaining({
        to: ['rita@example.com'],
        subject: expect.stringContaining('[TP-1042]'),
        replyTo: 'patickets+tp1042@bgcengineering.ca',
        inReplyTo: '<newest@requester>',
        references: ['<older@graph>', '<newest@requester>'],
      }));
      expect(prismaMock.ticketThreadEntry.update).toHaveBeenCalledWith({
        where: { id: 9001 }, data: { emailMessageId: '<graph-77@bgcengineering.ca>' },
      });
      expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
      expect(email).toEqual(expect.objectContaining({ sent: true, via: 'msgraph', from: 'patickets@bgcengineering.ca' }));
    });

    test('SendGrid lane with an INGEST mailbox: Reply-To is the ingest mailbox plus-address (loop survives a Graph outage)', async () => {
      prismaMock.mailboxConnection.findFirst.mockImplementation(async ({ where }) => (
        where.mode.in.includes('ingest') ? { id: 4, address: 'patickets@bgcengineering.ca', mode: 'ingest' } : null
      ));
      sendgridMock.sendEmail.mockResolvedValue({ provider: 'sendgrid', messageId: '<tp-501-i@bgcengineering.ca>' });

      const { email } = await ticketService.addReply(501, 1, { bodyText: 'We are on it!' }, actor);

      expect(graphMailClientMock.sendMailAsMailbox).not.toHaveBeenCalled();
      expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ replyTo: 'patickets+tp1042@bgcengineering.ca' }));
      expect(email.sent).toBe(true);
    });

    test('SendGrid lane: Reply-To null without an ingest mailbox, threading headers ride along, minted Message-ID is stored on the entry', async () => {
      sendgridMock.sendEmail.mockResolvedValue({ provider: 'sendgrid', providerMessageId: 'sg-1', messageId: '<tp-501-abc@bgcengineering.ca>' });

      const { email } = await ticketService.addReply(501, 1, { bodyText: 'We are on it!' }, actor);

      expect(graphMailClientMock.sendMailAsMailbox).not.toHaveBeenCalled();
      expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
        to: ['rita@example.com'],
        ticketIdForMessageId: 501,
        inReplyTo: '<newest@requester>',
        references: ['<older@graph>', '<newest@requester>'],
      }));
      expect(sendgridMock.sendEmail.mock.calls[0][0]).toEqual(expect.objectContaining({ replyTo: null }));
      expect(prismaMock.ticketThreadEntry.update).toHaveBeenCalledWith({
        where: { id: 9001 }, data: { emailMessageId: '<tp-501-abc@bgcengineering.ca>' },
      });
      expect(email.sent).toBe(true);
    });

    test('Graph failure falls back to SendGrid with the same threading (and still stores the SendGrid Message-ID)', async () => {
      prismaMock.mailboxConnection.findFirst.mockResolvedValue({ id: 3, address: 'patickets@bgcengineering.ca' });
      graphMailClientMock.isConfigured.mockReturnValue(true);
      graphMailClientMock.sendMailAsMailbox.mockRejectedValue(new Error('Graph 503'));
      sendgridMock.sendEmail.mockResolvedValue({ provider: 'sendgrid', messageId: '<tp-501-fallback@bgcengineering.ca>' });

      const { email } = await ticketService.addReply(501, 1, { bodyText: 'We are on it!' }, actor);

      expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ inReplyTo: '<newest@requester>' }));
      expect(prismaMock.ticketThreadEntry.update).toHaveBeenCalledWith(expect.objectContaining({
        data: { emailMessageId: '<tp-501-fallback@bgcengineering.ca>' },
      }));
      expect(email.sent).toBe(true);
    });
  });

  // Phase CC (QA 08-26 #1): the SendGrid branch must SEND the cc, not just
  // echo it on the thread entry — the old test asserted storage only.
  test('TP-born reply with a Cc: sendEmail receives the cc AND the audit row persists ccRecipients', async () => {
    const { entry, email } = await ticketService.addReply(501, 1, {
      bodyText: 'Looping in your manager',
      cc: ['Boss@Example.com', 'colleague@example.com'],
    }, actor);

    expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: ['rita@example.com'],
      // emailListSchema lowercases on the way in; the wire gets the normalized list.
      cc: ['boss@example.com', 'colleague@example.com'],
    }));
    expect(prismaMock.notificationDelivery.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'sent',
        toRecipients: ['rita@example.com'],
        ccRecipients: ['boss@example.com', 'colleague@example.com'],
      }),
    }));
    // The thread entry still echoes the recipients for the conversation UI.
    expect(entry.rawPayload).toEqual({ to_emails: ['rita@example.com'], cc_emails: ['boss@example.com', 'colleague@example.com'] });
    expect(email.sent).toBe(true);
  });

  test('a Cc that is the requester (any case) is dropped from the wire — SendGrid rejects to/cc duplicates', async () => {
    await ticketService.addReply(501, 1, { bodyText: 'hi', cc: ['RITA@example.com'] }, actor);

    expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: ['rita@example.com'],
      cc: [],
    }));
    expect(prismaMock.notificationDelivery.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ ccRecipients: [] }),
    }));
  });

  test('a failed requester email still records the attempted ccRecipients on the failed audit row', async () => {
    sendgridMock.sendEmail.mockRejectedValue(new Error('SendGrid 403'));

    const { email } = await ticketService.addReply(501, 1, { bodyText: 'hi', cc: ['boss@example.com'] }, actor);

    expect(email.sent).toBe(false);
    expect(prismaMock.notificationDelivery.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'failed_permanent', ccRecipients: ['boss@example.com'] }),
    }));
  });

  // 30 Sep 2026: an Auto-help answer that carries its own signature asks the
  // reply path to leave the agent's off (replyOptions.signatureOverride null).
  test('the agent signature is added unless the reply says it already has one', async () => {
    const before = prismaMock.userEmailSignature;
    prismaMock.userEmailSignature = {
      findUnique: jest.fn(async () => ({ enabled: true, html: '<p>Agent Sig</p>', text: 'Agent Sig', spacing: 'tight' })),
    };
    try {
      await ticketService.addReply(501, 1, { bodyHtml: '<p>Hello</p>' }, actor);
      expect(sendgridMock.sendEmail.mock.calls.at(-1)[0].html).toContain('Agent Sig');
      await ticketService.addReply(501, 1, { bodyHtml: '<p>Hello again</p>' }, actor, [], { signatureOverride: null });
      expect(sendgridMock.sendEmail.mock.calls.at(-1)[0].html).not.toContain('Agent Sig');
    } finally {
      prismaMock.userEmailSignature = before;
    }
  });

  // 30 Sep 2026: a note with two pasted screenshots (338 KB) was refused as
  // "too long". Pasted pictures now become attachments on the server.
  test('pictures pasted into the text become attachments; the text keeps a marker and passes', async () => {
    const jpeg = Buffer.alloc(180 * 1024, 7).toString('base64');
    const bodyHtml = `<p>See the error:</p><img src="data:image/jpeg;base64,${jpeg}"><p>and</p><img alt="x" src='data:image/png;base64,${jpeg}'>`;
    expect(bodyHtml.length).toBeGreaterThan(200000);

    await ticketService.addReply(501, 1, { bodyHtml }, actor);

    const uploads = attachmentServiceMock.upload.mock.calls.map(([arg]) => [arg.fileName, arg.contentType]);
    expect(uploads).toEqual([['pasted-image-1.jpg', 'image/jpeg'], ['pasted-image-2.png', 'image/png']]);
    const sent = sendgridMock.sendEmail.mock.calls.at(-1)[0];
    expect(sent.attachments.map((a) => a.name)).toEqual(['pasted-image-1.jpg', 'pasted-image-2.png']);
    expect(sent.html).toContain('[Pasted image attached: pasted-image-1.jpg]');
    expect(sent.html).not.toContain('data:image');
  });

  test('reply attachments ride the SendGrid path as mailable copies (name/contentType/base64)', async () => {
    const files = [
      { originalname: 'invoice.pdf', mimetype: 'application/pdf', size: 5, buffer: Buffer.from('%PDF-') },
    ];

    await ticketService.addReply(501, 1, { bodyText: 'attached' }, actor, files);

    expect(attachmentServiceMock.upload).toHaveBeenCalledWith(expect.objectContaining({ fileName: 'invoice.pdf', threadEntryId: 9001 }));
    expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      attachments: [{ name: 'invoice.pdf', contentType: 'application/pdf', contentBytes: Buffer.from('%PDF-').toString('base64') }],
    }));
  });

  test('FS-born reply with a Cc forwards ccEmails to createReply (FS emails the cc itself)', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9) });
    fsClientMock.createReply.mockResolvedValue({ conversation: { id: 42020 } });

    await ticketService.addReply(501, 1, { bodyText: 'fs cc', cc: ['boss@example.com'] }, actor);

    expect(fsClientMock.createReply).toHaveBeenCalledWith(9, expect.stringContaining('fs cc'), { ccEmails: ['boss@example.com'], attachments: [] });
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
  });

  test('private notes never email the requester', async () => {
    await ticketService.addPrivateNote(501, 1, { bodyText: 'internal context' }, actor);
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
    expect(prismaMock.ticketThreadEntry.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ isPrivate: true, visibility: 'private', eventType: 'note', authorType: 'agent' }),
    }));
    // Human notes carry an explicit systemNote:false on the workflow event (TU-3g).
    expect(lifecycleMock.emitTicketEvent).toHaveBeenCalledWith('ticket.note_added', 501, expect.objectContaining({
      extra: expect.objectContaining({ systemNote: false }),
    }));
  });

  test('systemNote option (TU-3g): machine-written notes store authorType system and flag the event', async () => {
    await ticketService.addPrivateNote(501, 1, { bodyText: 'Resubmitted via API — 2 fields changed' }, actor, [], { systemNote: true });
    expect(prismaMock.ticketThreadEntry.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ isPrivate: true, eventType: 'note', authorType: 'system' }),
    }));
    expect(lifecycleMock.emitTicketEvent).toHaveBeenCalledWith('ticket.note_added', 501, expect.objectContaining({
      extra: expect.objectContaining({ systemNote: true }),
    }));
  });

  test('FS-born replies go through the FreshService API and cache locally as mirrored', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9) });
    fsClientMock.createReply.mockResolvedValue({ conversation: { id: 42001 } });

    const { entry, email } = await ticketService.addReply(501, 1, { bodyText: 'hello from TP' }, actor);

    expect(fsClientMock.createReply).toHaveBeenCalledWith(9, expect.stringContaining('hello from TP'), { ccEmails: [], attachments: [] });
    expect(entry.externalEntryId).toBe('fs-conversation:42001');
    expect(entry.mirrorState).toBe('mirrored');
    expect(email).toEqual({ sent: true, via: 'freshservice' });
    // TP does NOT email the requester for FS-born replies — FS does.
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
    expect(mirrorServiceMock.enqueueThreadEntry).not.toHaveBeenCalled();
  });

  test('FS-born private notes mirror through addNote(private)', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9) });
    fsClientMock.addNote.mockResolvedValue({ conversation: { id: 42002 } });

    await ticketService.addPrivateNote(501, 1, { bodyText: 'fs-born internal' }, actor);

    expect(fsClientMock.addNote).toHaveBeenCalledWith(9, expect.stringContaining('fs-born internal'), { isPrivate: true, attachments: [] });
  });

  test('FS-born sends use the high-priority interactive client, not the background mirror client', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9) });
    fsClientMock.createReply.mockResolvedValue({ conversation: { id: 42003 } });

    await ticketService.addReply(501, 1, { bodyText: 'jump the queue' }, actor);

    expect(mirrorServiceMock.getInteractiveClient).toHaveBeenCalledWith(1);
    expect(mirrorServiceMock.getClient).not.toHaveBeenCalled();
  });

  test('a rate-limit queue timeout surfaces as an honest 503 "busy — nothing changed" error', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9) });
    const queueTimeout = new Error('FreshService request timed out after 15s waiting in the rate-limit queue (240 queued, 3 in-flight) — the request was never sent');
    queueTimeout.code = 'FS_QUEUE_TIMEOUT';
    fsClientMock.createReply.mockRejectedValue(queueTimeout);

    await expect(ticketService.addReply(501, 1, { bodyText: 'busy queue' }, actor))
      .rejects.toMatchObject({ statusCode: 503, message: expect.stringContaining('nothing was changed') });
    // The local thread cache must not record a reply that never reached FS.
    expect(prismaMock.ticketThreadEntry.create).not.toHaveBeenCalled();
  });

  test('native replies queue for the mirror', async () => {
    await ticketService.addReply(501, 1, { bodyText: 'native reply' }, actor);
    expect(mirrorServiceMock.enqueueThreadEntry).toHaveBeenCalledWith(1, 501, 9001);
    expect(fsClientMock.createReply).not.toHaveBeenCalled();
  });

  test('reply bodyHtml is sanitized server-side: scripts/handlers stripped, pasted table kept (Phase C)', async () => {
    const dirty = '<table style="border-collapse:collapse"><tbody><tr>'
      + '<td colspan="2" style="border:1px solid #ccc">Amount</td></tr></tbody></table>'
      + '<script>alert(1)</script><img src="https://ok.example/a.png" onerror="alert(2)">'
      + '<a href="javascript:alert(3)">x</a>';
    const { entry } = await ticketService.addReply(501, 1, { bodyHtml: dirty, bodyText: 'Amount' }, actor);
    expect(entry.bodyHtml).toContain('<table');
    expect(entry.bodyHtml).toContain('colspan="2"');
    expect(entry.bodyHtml).toContain('border:1px solid #ccc');
    expect(entry.bodyHtml).not.toContain('<script');
    expect(entry.bodyHtml).not.toContain('onerror');
    expect(entry.bodyHtml).not.toContain('javascript:');
    // The requester email body is built from the SANITIZED html.
    expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      html: expect.not.stringContaining('<script'),
    }));
  });

  test('note bodyHtml is sanitized on the note path too', async () => {
    await ticketService.addPrivateNote(501, 1, { bodyHtml: '<p>ok</p><script>boom()</script>', bodyText: 'ok' }, actor);
    expect(prismaMock.ticketThreadEntry.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ bodyHtml: expect.not.stringContaining('<script') }),
    }));
  });

  test('a body that sanitizes to nothing is rejected, not stored blank', async () => {
    await expect(ticketService.addReply(501, 1, { bodyHtml: '<script>alert(1)</script>' }, actor))
      .rejects.toThrow(/body is required/i);
    expect(prismaMock.ticketThreadEntry.create).not.toHaveBeenCalled();
  });

  test('resolving stamps resolvedAt + resolutionTimeSeconds and closes the active episode', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, assignedTechId: 7 });

    const result = await ticketService.changeStatus(501, 1, 'Resolved', actor);

    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'Resolved',
        resolvedAt: expect.any(Date),
        resolutionTimeSeconds: expect.any(Number),
        mirrorState: 'pending',
      }),
    }));
    expect(prismaMock.ticketAssignmentEpisode.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ endMethod: 'closed' }),
    }));
    expect(result.changed).toBe(true);
  });

  test('reopening clears resolution fields', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({
      ...nativeTicket, status: 'Resolved', resolvedAt: new Date(), resolutionTimeSeconds: 3600,
    });

    await ticketService.changeStatus(501, 1, 'Open', actor);

    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'Open', resolvedAt: null, closedAt: null, resolutionTimeSeconds: null }),
    }));
  });

  test('assignTicket self-pick creates a self_picked episode', async () => {
    prismaMock.technician.findFirst.mockResolvedValue({ id: 7, name: 'Terry Tech' });
    const agentActor = { ...actor, technicianId: 7, name: 'Terry Tech' };

    await ticketService.assignTicket(501, 1, 7, agentActor);

    expect(prismaMock.ticketAssignmentEpisode.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ technicianId: 7, startMethod: 'self_picked' }),
    }));
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ assignedTechId: 7, isSelfPicked: true, mirrorState: 'pending' }),
    }));
  });

  test('reassignment ends the previous episode', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, assignedTechId: 3 });
    prismaMock.technician.findFirst.mockResolvedValue({ id: 7, name: 'Terry Tech' });

    await ticketService.assignTicket(501, 1, 7, actor);

    expect(prismaMock.ticketAssignmentEpisode.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ technicianId: 3, endedAt: null }),
      data: expect.objectContaining({ endMethod: 'reassigned' }),
    }));
    expect(prismaMock.ticketAssignmentEpisode.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ technicianId: 7, startMethod: 'coordinator_assigned' }),
    }));
  });
});

// QA 08-04 #9: the FS-born write-back must flag manual reassignments that
// override a completed AI decision (aiOverride), exactly like assignTicket —
// this is what feeds the "Why the override?" one-click prompt in the UI.
describe('ticketService.updateFsTicket (FS-born write-back)', () => {
  const fsBornTicket = {
    id: 601,
    workspaceId: 1,
    origin: 'freshservice',
    nativeNumber: null,
    freshserviceTicketId: BigInt(231309),
    subject: 'Payment receipt',
    status: 'Open',
    priority: 3,
    createdAt: new Date('2026-08-01T10:00:00Z'),
    assignedTechId: 3,
    firstAssignedAt: new Date('2026-08-01T11:00:00Z'),
    resolvedAt: null,
    closedAt: null,
    internalCategoryId: null,
    internalSubcategoryId: null,
    tpSkill: null,
    tpSubskill: null,
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
    assignedTech: { id: 3, name: 'Ava Original' },
    internalCategory: null,
    internalSubcategory: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.workspace.findUnique.mockResolvedValue({
      id: 1, name: 'IT', isActive: true, tpSkillCustomField: 'tp_skill', tpSubskillCustomField: 'tp_subskill',
    });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...fsBornTicket });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({
      ...fsBornTicket, ...data, assignedTech: data.assignedTechId ? { id: data.assignedTechId, name: 'Terry Tech' } : null,
    }));
    prismaMock.technician.findFirst.mockResolvedValue({ id: 7, name: 'Terry Tech', freshserviceId: '9007', origin: 'freshservice' });
    fsClientMock.updateTicketFields.mockResolvedValue({ responder_id: 9007, updated_at: '2026-08-04T10:00:00Z' });
    ticketActivityRepositoryMock.create.mockResolvedValue({});
  });

  test('reassigning away from the AI pick returns aiOverride: true (parity with assignTicket)', async () => {
    prismaMock.assignmentPipelineRun.findFirst.mockResolvedValue({
      decision: 'auto_assigned', status: 'completed', assignedTechId: 3,
    });

    const result = await ticketService.updateFsTicket(601, 1, { assignedTechId: 7 }, actor);

    expect(fsClientMock.updateTicketFields).toHaveBeenCalledWith(231309, expect.objectContaining({ responder_id: 9007 }));
    expect(result.synced).toEqual(['assignee']);
    expect(result.aiOverride).toBe(true);
  });

  test('reassigning to the AI pick itself returns aiOverride: false', async () => {
    prismaMock.assignmentPipelineRun.findFirst.mockResolvedValue({
      decision: 'auto_assigned', status: 'completed', assignedTechId: 7,
    });

    const result = await ticketService.updateFsTicket(601, 1, { assignedTechId: 7 }, actor);

    expect(result.aiOverride).toBe(false);
  });

  test('no completed AI decision on record returns aiOverride: false', async () => {
    prismaMock.assignmentPipelineRun.findFirst.mockResolvedValue(null);

    const result = await ticketService.updateFsTicket(601, 1, { assignedTechId: 7 }, actor);

    expect(result.aiOverride).toBe(false);
  });

  test('unassigning never flags an override (and skips the pipeline lookup)', async () => {
    fsClientMock.updateTicketFields.mockResolvedValue({ responder_id: null, updated_at: '2026-08-04T10:00:00Z' });

    const result = await ticketService.updateFsTicket(601, 1, { assignedTechId: null }, actor);

    expect(result.aiOverride).toBe(false);
    expect(prismaMock.assignmentPipelineRun.findFirst).not.toHaveBeenCalled();
  });

  test('non-assignment changes skip the override check entirely', async () => {
    fsClientMock.updateTicketFields.mockResolvedValue({ priority: 2, updated_at: '2026-08-04T10:00:00Z' });

    const result = await ticketService.updateFsTicket(601, 1, { priority: 2 }, actor);

    expect(result.synced).toEqual(['priority']);
    expect(result.aiOverride).toBe(false);
    expect(prismaMock.assignmentPipelineRun.findFirst).not.toHaveBeenCalled();
  });
});

// QA 08-05 #6 (Cambio #236253): FS demands a department_id on status changes
// but the interceptor-wrapped error hid the field-level detail, so the
// retry-with-department branch never fired ("Validation failed", no retry).
// These tests pin the error shape the axios interceptor actually produces
// (ExternalAPIError; raw axios error only under .originalError) and the
// three-step department ladder: FS ticket → FS requester → mirror resolver
// (TP department / Entra office location / workspace fallback).
describe('ticketService.updateFsTicket — required-department auto-resolution', () => {
  const fsBornTicket = {
    id: 601,
    workspaceId: 1,
    origin: 'freshservice',
    nativeNumber: null,
    freshserviceTicketId: BigInt(236253),
    subject: 'Cambio access',
    status: 'Open',
    priority: 3,
    createdAt: new Date('2026-08-01T10:00:00Z'),
    assignedTechId: 3,
    firstAssignedAt: new Date('2026-08-01T11:00:00Z'),
    resolvedAt: null,
    closedAt: null,
    internalCategoryId: null,
    internalSubcategoryId: null,
    tpSkill: null,
    tpSubskill: null,
    department: null,
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com', entraOfficeLocation: 'Toronto', entraDepartment: null },
    assignedTech: { id: 3, name: 'Ava Original' },
    internalCategory: null,
    internalSubcategory: null,
  };

  // The exact shape thrown by the freshservice.js response interceptor: an
  // ExternalAPIError whose `.response` is UNDEFINED — the axios error (with
  // response.data.errors[]) survives only under `.originalError`. With
  // `direct: true` the interceptor's own freshserviceDetail/Status stamps are
  // included too; `direct: false` simulates detail surviving ONLY via
  // originalError, which is what the old `error.response?.data` reads missed.
  function interceptorWrappedError({ direct = true, errors } = {}) {
    const detail = {
      description: 'Validation failed',
      errors: errors || [{ field: 'department_id', message: "It should be a/an Positive Integer,It should not be blank if 'Status' is 'Closed'", code: 'invalid_value' }],
    };
    const axiosError = new Error('Request failed with status code 400');
    axiosError.response = { status: 400, data: detail };
    axiosError.config = { url: '/tickets/236253' };
    const wrapped = new ExternalAPIError('FreshService', detail.description, axiosError);
    if (direct) {
      wrapped.freshserviceStatus = 400;
      wrapped.freshserviceDetail = detail;
    }
    return wrapped;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.workspace.findUnique.mockResolvedValue({
      id: 1, name: 'IT', isActive: true, tpSkillCustomField: 'tp_skill', tpSubskillCustomField: 'tp_subskill',
    });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...fsBornTicket });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({ ...fsBornTicket, ...data }));
    ticketActivityRepositoryMock.create.mockResolvedValue({});
  });

  test('regression: interceptor-wrapped error (detail only under .originalError) still enters the department retry', async () => {
    fsClientMock.updateTicketFields
      .mockRejectedValueOnce(interceptorWrappedError({ direct: false }))
      .mockResolvedValueOnce({ priority: 2, updated_at: '2026-08-05T10:00:00Z' });
    fsClientMock.getTicket.mockResolvedValue({ id: 236253, department_id: 555 });

    const result = await ticketService.updateFsTicket(601, 1, { priority: 2 }, actor);

    expect(fsClientMock.updateTicketFields).toHaveBeenCalledTimes(2);
    expect(fsClientMock.updateTicketFields).toHaveBeenLastCalledWith(236253, expect.objectContaining({ priority: 2, department_id: 555 }));
    expect(fsClientMock.fetchRequester).not.toHaveBeenCalled();
    expect(mirrorServiceMock.resolveDepartmentId).not.toHaveBeenCalled();
    expect(result.synced).toEqual(['priority']);
  });

  test('ladder step 2: FS requester department fills in when the FS ticket has none', async () => {
    fsClientMock.updateTicketFields
      .mockRejectedValueOnce(interceptorWrappedError())
      .mockResolvedValueOnce({ priority: 2, updated_at: '2026-08-05T10:00:00Z' });
    fsClientMock.getTicket.mockResolvedValue({ id: 236253, department_id: null, requester_id: 9040 });
    fsClientMock.fetchRequester.mockResolvedValue({ id: 9040, department_ids: [777] });

    await ticketService.updateFsTicket(601, 1, { priority: 2 }, actor);

    expect(fsClientMock.fetchRequester).toHaveBeenCalledWith(9040);
    expect(fsClientMock.updateTicketFields).toHaveBeenLastCalledWith(236253, expect.objectContaining({ department_id: 777 }));
    expect(mirrorServiceMock.resolveDepartmentId).not.toHaveBeenCalled();
  });

  test('ladder step 3 (Cambio case): no FS department anywhere — Entra office-location resolution supplies it', async () => {
    fsClientMock.updateTicketFields
      .mockRejectedValueOnce(interceptorWrappedError())
      .mockResolvedValueOnce({ status: 4, updated_at: '2026-08-05T10:00:00Z' });
    fsClientMock.getTicket.mockResolvedValue({ id: 236253, department_id: null, requester_id: 9040 });
    fsClientMock.fetchRequester.mockResolvedValue({ id: 9040, department_ids: [] });
    mirrorServiceMock.resolveDepartmentId.mockResolvedValue(1000131297);

    const result = await ticketService.updateFsTicket(601, 1, { status: 'Resolved' }, actor);

    expect(fsClientMock.getTicket).toHaveBeenCalled();
    expect(fsClientMock.fetchRequester).toHaveBeenCalled();
    expect(mirrorServiceMock.resolveDepartmentId).toHaveBeenCalledWith(fsClientMock, expect.objectContaining({ id: 601 }));
    expect(fsClientMock.updateTicketFields).toHaveBeenLastCalledWith(236253, expect.objectContaining({ status: 4, department_id: 1000131297 }));
    expect(result.synced).toEqual(['status']);
  });

  test('genuinely unresolvable department fails with the full-ladder message', async () => {
    fsClientMock.updateTicketFields.mockRejectedValue(interceptorWrappedError());
    fsClientMock.getTicket.mockResolvedValue({ id: 236253, department_id: null, requester_id: null });
    mirrorServiceMock.resolveDepartmentId.mockResolvedValue(undefined);

    await expect(ticketService.updateFsTicket(601, 1, { priority: 2 }, actor))
      .rejects.toThrow(/no department on the FS ticket, its requester, or an Entra office-location match/);
    expect(fsClientMock.updateTicketFields).toHaveBeenCalledTimes(1); // no retry without a department
  });

  test('a 405 from FreshService (ticket already spam/deleted there) is a 409 with a reason, not a raw 500', async () => {
    const refused = new Error('PUT method is not allowed. It should be one of these method(s): GET');
    refused.freshserviceStatus = 405;
    refused.freshserviceDetail = { description: 'PUT method is not allowed. It should be one of these method(s): GET' };
    fsClientMock.updateTicketFields.mockRejectedValue(refused);

    const err = await ticketService.updateFsTicket(601, 1, { priority: 2 }, actor).catch((e) => e);
    expect(err.statusCode).toBe(409);
    expect(err.isOperational).toBe(true);
    expect(err.message).toMatch(/marked spam or deleted there/);
    expect(fsClientMock.getTicket).not.toHaveBeenCalled();
  });

  test('a 4xx refusal without a field list carries the FreshService reason as a validation error', async () => {
    const refused = new Error('Request failed with status code 403');
    refused.freshserviceStatus = 403;
    refused.freshserviceDetail = { description: 'Access denied: ticket belongs to another workspace' };
    fsClientMock.updateTicketFields.mockRejectedValue(refused);

    const err = await ticketService.updateFsTicket(601, 1, { priority: 2 }, actor).catch((e) => e);
    expect(err.statusCode).toBe(400);
    expect(err.message).toMatch(/FreshService rejected the change — Access denied: ticket belongs to another workspace/);
  });

  test('non-department validation errors render field labels via the wrapped detail', async () => {
    fsClientMock.updateTicketFields.mockRejectedValue(interceptorWrappedError({
      direct: false,
      errors: [{ field: 'group_id', message: 'incorrect group for this workspace' }],
    }));

    await expect(ticketService.updateFsTicket(601, 1, { priority: 2 }, actor))
      .rejects.toThrow(/FreshService rejected the change — Group: incorrect group for this workspace/);
    expect(fsClientMock.getTicket).not.toHaveBeenCalled(); // not a department problem → no retry ladder
  });

  test('department retry that fails again surfaces the friendly field-label error', async () => {
    fsClientMock.updateTicketFields
      .mockRejectedValueOnce(interceptorWrappedError({
        errors: [{ field: 'department_id', message: 'It should be of type Null', code: 'missing_field' }],
      }))
      .mockRejectedValueOnce(interceptorWrappedError({
        direct: false,
        errors: [{ field: 'department_id', message: 'It should be of type Null', code: 'missing_field' }],
      }));
    fsClientMock.getTicket.mockResolvedValue({ id: 236253, department_id: 555 });

    await expect(ticketService.updateFsTicket(601, 1, { priority: 2 }, actor))
      .rejects.toThrow(/Department is required but not set/);
    expect(fsClientMock.updateTicketFields).toHaveBeenCalledTimes(2);
  });
});

// QA 08-04 #13: editable resolution due date. TP-born tickets accept ISO
// dueBy/frDueBy (null clears), stamp the dueBySetBy ownership marker, audit
// as due_changed, and skip the FS mirror (its copy doesn't carry due dates).
describe('ticketService.updateTicketFields (due-date editing)', () => {
  const nativeTicket = {
    id: 501,
    workspaceId: 1,
    origin: 'ticketpulse',
    nativeNumber: 1042,
    freshserviceTicketId: null,
    subject: 'Laptop will not boot',
    status: 'Open',
    priority: 3,
    createdAt: new Date('2026-08-01T10:00:00Z'),
    assignedTechId: null,
    dueBy: new Date('2026-08-06T23:59:00Z'),
    dueBySetBy: 'sla',
    frDueBy: new Date('2026-08-05T18:00:00Z'),
    internalCategoryId: null,
    internalSubcategoryId: null,
    groupId: null,
    internalGroupId: null,
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
    assignedTech: null,
    internalCategory: null,
    internalSubcategory: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({
      ...nativeTicket, ...data, requester: nativeTicket.requester, assignedTech: null,
    }));
    ticketActivityRepositoryMock.create.mockResolvedValue({});
  });

  test('an ISO dueBy sets the clock, stamps dueBySetBy=manual and audits due_changed', async () => {
    const iso = '2026-08-08T23:59:00.000Z';
    const result = await ticketService.updateTicketFields(501, 1, { dueBy: iso }, actor);

    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ dueBy: new Date(iso), dueBySetBy: 'manual' }),
    }));
    expect(ticketActivityRepositoryMock.create).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'due_changed',
      details: expect.objectContaining({
        changes: { dueBy: { from: '2026-08-06T23:59:00.000Z', to: iso } },
      }),
    }));
    expect(result.changed).toBe(true);
  });

  test('null dueBy clears the date AND the ownership marker', async () => {
    await ticketService.updateTicketFields(501, 1, { dueBy: null }, actor);

    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ dueBy: null, dueBySetBy: null }),
    }));
    expect(ticketActivityRepositoryMock.create).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'due_changed',
      details: expect.objectContaining({
        changes: { dueBy: { from: '2026-08-06T23:59:00.000Z', to: null } },
      }),
    }));
  });

  test('due-only edits skip the FS mirror (no mirrorState churn, no field-sync job)', async () => {
    await ticketService.updateTicketFields(501, 1, { dueBy: '2026-08-08T23:59:00.000Z' }, actor);

    const { data } = prismaMock.ticket.update.mock.calls.find(([args]) => args.data.dueBy)[0];
    expect(data.mirrorState).toBeUndefined();
    expect(mirrorServiceMock.enqueueFieldSync).not.toHaveBeenCalled();
  });

  test('a mixed edit (priority + dueBy) still mirrors and writes BOTH audit types', async () => {
    await ticketService.updateTicketFields(501, 1, { priority: 1, dueBy: '2026-08-08T23:59:00.000Z' }, actor);

    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ priority: 1, dueBy: expect.any(Date), mirrorState: 'pending' }),
    }));
    expect(mirrorServiceMock.enqueueFieldSync).toHaveBeenCalledWith(1, 501);
    const auditTypes = ticketActivityRepositoryMock.create.mock.calls.map(([a]) => a.activityType);
    // QA 11-23: the priority part is its own priority_changed row (no fields_updated
    // row when priority was the only other field), and the due change stays in due_changed.
    expect(auditTypes).toEqual(expect.arrayContaining(['priority_changed', 'due_changed']));
    expect(auditTypes).not.toContain('fields_updated');
    const priorityAudit = ticketActivityRepositoryMock.create.mock.calls.find(([a]) => a.activityType === 'priority_changed')[0];
    expect(priorityAudit.details.dueBy).toBeUndefined();
    expect(priorityAudit.details.to).toBe('Low');
  });

  test('frDueBy edits never touch the dueBy ownership marker', async () => {
    await ticketService.updateTicketFields(501, 1, { frDueBy: '2026-08-05T20:00:00.000Z' }, actor);

    const { data } = prismaMock.ticket.update.mock.calls.find(([args]) => args.data.frDueBy)[0];
    expect(data.frDueBy).toEqual(new Date('2026-08-05T20:00:00.000Z'));
    expect(data.dueBySetBy).toBeUndefined();
    expect(ticketActivityRepositoryMock.create).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'due_changed',
      details: expect.objectContaining({
        changes: { frDueBy: { from: '2026-08-05T18:00:00.000Z', to: '2026-08-05T20:00:00.000Z' } },
      }),
    }));
  });

  test('re-sending the current dueBy is a no-op (no update, no audit)', async () => {
    const result = await ticketService.updateTicketFields(501, 1, { dueBy: '2026-08-06T23:59:00.000Z' }, actor);

    expect(result.changed).toBe(false);
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
    expect(ticketActivityRepositoryMock.create).not.toHaveBeenCalled();
  });

  test('rejects non-ISO garbage via the strict schema', async () => {
    await expect(ticketService.updateTicketFields(501, 1, { dueBy: 'next tuesday' }, actor))
      .rejects.toThrow(ValidationError);
  });

  test('FS-born tickets are rejected — FreshService owns their SLA clocks', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({
      ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(231309),
    });

    await expect(ticketService.updateTicketFields(501, 1, { dueBy: '2026-08-08T23:59:00.000Z' }, actor))
      .rejects.toThrow(/owned by FreshService/i);
  });

  test('createTicket stamps dueBySetBy=sla when the policy clock sets dueBy', async () => {
    armCreateDefaults();
    prismaMock.slaPolicy.findFirst.mockResolvedValue({
      firstResponseMinutes: 60, resolveMinutes: 480, isActive: true,
    });

    await ticketService.createTicket(1, {
      subject: 'Laptop will not boot',
      requesterEmail: 'rita@example.com',
    }, actor);

    expect(prismaMock.ticket.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ dueBy: expect.any(Date), dueBySetBy: 'sla' }),
    }));
  });
});

// QA 08-04 #14: queue sorting — dueBy joins the whitelist (nulls last) and
// sort=status orders by LIFECYCLE rank (Open first asc), not alphabetically.
// Status pages are assembled bucket-by-bucket (groupBy counts → per-status
// findMany slices), so these tests pin the slice math across pages.
describe('ticketService.listTickets sorting', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, internalDomains: [] });
    prismaMock.ticket.count.mockResolvedValue(0);
    prismaMock.ticket.findMany.mockResolvedValue([]);
    prismaMock.$queryRaw.mockResolvedValue([]);
  });

  test('sort=dueBy orders by due date with undated tickets last', async () => {
    await ticketService.listTickets(1, { sort: 'dueBy', dir: 'asc' });

    expect(prismaMock.ticket.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ dueBy: { sort: 'asc', nulls: 'last' } }, { id: 'desc' }],
    }));
  });

  test('resolvedFrom/resolvedTo filter on resolvedAt and switch off the created-date window (5 Nov 2026)', async () => {
    await ticketService.listTickets(1, { segment: 'resolved', assignee: '7', resolvedFrom: '2026-10-29', createdWithin: '7d' });
    const where = prismaMock.ticket.findMany.mock.calls.at(-1)[0].where;
    // QA 11-30 #3: the start of 29 Oct in Pacific time (PDT, UTC-7), not UTC midnight.
    expect(where.resolvedAt.gte.toISOString()).toBe('2026-10-29T07:00:00.000Z');
    expect(JSON.stringify(where)).not.toContain('"createdAt"');
  });

  test('the overdue segment counts first-response lateness on TP-born tickets only', async () => {
    await ticketService.listTickets(1, { segment: 'overdue' });
    const where = prismaMock.ticket.findMany.mock.calls.at(-1)[0].where;
    const or = where.AND.find((c) => c.OR).OR;
    expect(or).toEqual(expect.arrayContaining([
      expect.objectContaining({ dueBy: expect.any(Object) }),
      expect.objectContaining({ origin: 'ticketpulse', firstPublicAgentReplyAt: null }),
    ]));
  });

  test('unknown sort values still fall back to createdAt', async () => {
    await ticketService.listTickets(1, { sort: 'evil;drop', dir: 'asc' });

    expect(prismaMock.ticket.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: 'asc' }, { id: 'desc' }],
    }));
  });

  // Phase QC (Mega 08-23): the optional Source/Department queue columns sort
  // server-side — nullable columns, so blanks trail in BOTH directions like
  // dueBy. department orders by the ticket's own column (requester-profile
  // fallback rows deliberately sort with the nulls).
  test('sort=source joins the whitelist with nulls last', async () => {
    await ticketService.listTickets(1, { sort: 'source', dir: 'asc' });

    expect(prismaMock.ticket.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ source: { sort: 'asc', nulls: 'last' } }, { id: 'desc' }],
    }));
  });

  test('sort=department joins the whitelist with nulls last (desc too)', async () => {
    await ticketService.listTickets(1, { sort: 'department', dir: 'desc' });

    expect(prismaMock.ticket.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ department: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    }));
  });

  test('sort=status asc assembles the page Open-first (lifecycle rank, not alphabetical)', async () => {
    // Alphabetically Closed < Open < Pending — the ranked page must still
    // start with Open even though groupBy returns Closed first.
    prismaMock.ticket.groupBy.mockResolvedValueOnce([
      { status: 'Closed', _count: { _all: 2 } },
      { status: 'Open', _count: { _all: 1 } },
      { status: 'Pending', _count: { _all: 30 } },
    ]).mockResolvedValueOnce([]); // nothing parked

    const result = await ticketService.listTickets(1, { sort: 'status', dir: 'asc', pageSize: 25 });

    expect(result.total).toBe(33);
    const calls = prismaMock.ticket.findMany.mock.calls.map(([args]) => args);
    expect(calls).toHaveLength(2); // Closed never reached on page 1
    expect(calls[0]).toEqual(expect.objectContaining({
      where: { AND: [expect.any(Object), { status: 'Open' }] },
      orderBy: [{ id: 'desc' }],
      skip: 0,
      take: 1,
    }));
    expect(calls[1]).toEqual(expect.objectContaining({
      where: { AND: [expect.any(Object), { status: 'Pending' }] },
      skip: 0,
      take: 24,
    }));
  });

  test('sort=status desc page 2 continues the reversed rank exactly where page 1 ended', async () => {
    prismaMock.ticket.groupBy.mockResolvedValueOnce([
      { status: 'Closed', _count: { _all: 2 } },
      { status: 'Open', _count: { _all: 1 } },
      { status: 'Pending', _count: { _all: 30 } },
    ]).mockResolvedValueOnce([]); // nothing parked

    // desc rank: Closed(2), Pending(30), Open(1); page 2 skips the first 25.
    const result = await ticketService.listTickets(1, { sort: 'status', dir: 'desc', page: 2, pageSize: 25 });

    expect(result.total).toBe(33);
    const calls = prismaMock.ticket.findMany.mock.calls.map(([args]) => args);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(expect.objectContaining({
      where: { AND: [expect.any(Object), { status: 'Pending' }] },
      skip: 23, // 25 - Closed's 2
      take: 7,  // Pending's remaining rows
    }));
    expect(calls[1]).toEqual(expect.objectContaining({
      where: { AND: [expect.any(Object), { status: 'Open' }] },
      skip: 0,
      take: 1,
    }));
  });
});

describe('ticketService.listTickets sort=status — parked after Pending (QA 09-24 #1)', () => {
  beforeEach(() => { jest.clearAllMocks(); prismaMock.ticket.findMany.mockResolvedValue([]); });

  test('parked Pending tickets form their own bucket after the Pending statuses, before Resolved', async () => {
    prismaMock.ticket.groupBy.mockResolvedValueOnce([
      { status: 'Open', _count: { _all: 2 } },
      { status: 'Pending', _count: { _all: 5 } },
      { status: 'Resolved', _count: { _all: 4 } },
    ]).mockResolvedValueOnce([{ status: 'Pending', _count: { _all: 3 } }]);

    const result = await ticketService.listTickets(1, { sort: 'status', dir: 'asc', pageSize: 25 });

    expect(result.total).toBe(11);
    const calls = prismaMock.ticket.findMany.mock.calls.map(([args]) => args);
    expect(calls.map((c) => c.where.AND.slice(1))).toEqual([
      [{ status: 'Open' }],
      [{ status: 'Pending' }, { parkedUntil: null }],
      [{ status: 'Pending' }, { parkedUntil: { not: null } }],
      [{ status: 'Resolved' }],
    ]);
    expect(calls.map((c) => c.take)).toEqual([2, 2, 3, 4]);
  });
});

// Mega 08-30 Phase QX (QA 08-27 #3): the queue "State" column — FS-style
// "who acts next" (requester_responded > response_due > new), distinct from
// stateChip's SLA-clock precedence, with the sparse-history guard.
describe('ticketService.deriveQueueState (Phase QX)', () => {
  const future = new Date(Date.now() + 3600 * 1000);
  const past = new Date(Date.now() - 3600 * 1000);
  const synced = new Date('2026-08-01T00:00:00Z');
  const tp = (over = {}) => ({
    origin: 'ticketpulse', status: 'Open', assignedTechId: null, firstPublicAgentReplyAt: null,
    frDueBy: null, dueBy: null, activitiesSyncedAt: null, activitiesSyncError: null, ...over,
  });
  const fs = (over = {}) => ({ ...tp({ origin: 'freshservice', activitiesSyncedAt: synced }), ...over });

  test.each([
    ['fresh unassigned TP-born → new', tp(), false, 'new'],
    ['first-response target, unassigned → response_due (beats new)', tp({ frDueBy: future }), false, 'response_due'],
    ['first-response target, assigned → response_due', tp({ frDueBy: future, assignedTechId: 7 }), false, 'response_due'],
    ['late first response still reads response_due (lateness is the SLA State\'s job)', tp({ frDueBy: past, assignedTechId: 7 }), false, 'response_due'],
    ['requester replied beats response_due', tp({ frDueBy: future, assignedTechId: 7 }), true, 'requester_responded'],
    ['requester replied beats new', tp(), true, 'requester_responded'],
    ['requester replied after the agent already replied', tp({ assignedTechId: 7, firstPublicAgentReplyAt: past }), true, 'requester_responded'],
    ['assigned + agent replied, quiet → null', tp({ assignedTechId: 7, firstPublicAgentReplyAt: past }), false, null],
    ['assigned, no FR target, no reply → null (not new: someone owns it)', tp({ assignedTechId: 7 }), false, null],
    ['Resolved → null', tp({ status: 'Resolved' }), false, null],
    ['Closed with a requester reply → still null (terminal)', tp({ status: 'Closed' }), true, null],
    ['Deleted → null', tp({ status: 'Deleted' }), true, null],
    ['Spam → null', tp({ status: 'Spam' }), false, null],
    ['Pending (paused) with FR target → null', tp({ status: 'Pending', frDueBy: future }), false, null],
    ['Pending (paused) unassigned → null, not new', tp({ status: 'Pending' }), false, null],
    ['Pending (paused) + requester replied → requester_responded', tp({ status: 'Pending' }), true, 'requester_responded'],
    // Sparse guard: FS-born, no known reply, activities never synced / errored.
    ['FS-born, synced, unassigned → new', fs(), false, 'new'],
    ['FS-born, synced, FR target → response_due', fs({ frDueBy: future }), false, 'response_due'],
    ['FS-born, activities never synced → null (unknowable, no guessed New)', fs({ activitiesSyncedAt: null }), false, null],
    ['FS-born, activities never synced, FR target → null (no guessed Response due)', fs({ activitiesSyncedAt: null, frDueBy: future }), false, null],
    ['FS-born, activities sync error → null even though synced once', fs({ activitiesSyncError: 'HTTP 500', frDueBy: future }), false, null],
    ['FS-born, sync error but requester replied → requester_responded (thread evidence is real)', fs({ activitiesSyncError: 'HTTP 500' }), true, 'requester_responded'],
    ['FS-born, sync error but agent reply known → null (nothing owed)', fs({ activitiesSyncError: 'HTTP 500', assignedTechId: 7, firstPublicAgentReplyAt: past }), false, null],
    ['TP-born never hits the guard (no activities feed)', tp({ activitiesSyncedAt: null, activitiesSyncError: null }), false, 'new'],
  ])('%s', (_label, ticket, awaitingReply, expected) => {
    expect(deriveQueueState(ticket, awaitingReply)).toBe(expected);
  });

  test('precedence differs from stateChip on purpose: requester reply wins over an open first-response clock', () => {
    const t = tp({ frDueBy: future, assignedTechId: 7 });
    expect(deriveStateChip(t, true)).toBe('response_due');
    expect(deriveQueueState(t, true)).toBe('requester_responded');
    const late = tp({ frDueBy: past, assignedTechId: 7 });
    expect(deriveStateChip(late, false)).toBe('overdue');
    expect(deriveQueueState(late, false)).toBe('response_due');
  });

  test('first-response lateness is TP-born only (5 Nov 2026): an FS-born row with no reply stamp is overdue only by its due date', () => {
    expect(deriveStateChip(fs({ frDueBy: past, assignedTechId: 7 }), false)).toBeNull();
    expect(deriveStateChip(fs({ frDueBy: future, assignedTechId: 7 }), false)).toBeNull();
    expect(deriveStateChip(fs({ frDueBy: past, dueBy: past, assignedTechId: 7 }), false)).toBe('overdue');
    expect(deriveStateChip(tp({ frDueBy: past, assignedTechId: 7 }), false)).toBe('overdue');
    expect(deriveStateChip(tp({ frDueBy: future, assignedTechId: 7 }), false)).toBe('response_due');
  });

  test('parseDateRange: date-only bounds are whole Pacific days; bad input → null', () => {
    // QA 11-30 #3: 29 Oct 00:00 PDT … 5 Nov 23:59:59.999 PST (2025: Vancouver
    // left daylight time on 2 Nov). 2025, not 2026: BC keeps UTC-7 from Nov 2026
    // and that answer depends on the runtime's tz data (bcPermanentTime.test.js).
    const r = parseDateRange('2025-10-29', '2025-11-05');
    expect(r.gte.toISOString()).toBe('2025-10-29T07:00:00.000Z');
    expect(r.lte.toISOString()).toBe('2025-11-06T07:59:59.999Z');
    expect(parseDateRange(null, null)).toBeNull();
    expect(parseDateRange('nope', null)).toBeNull();
    expect(parseDateRange('2026-02-30', null)).toBeNull();
    expect(FIRST_RESPONSE_TRACKED).toEqual({ origin: 'ticketpulse' });
  });

  test('parseDateRange at the DST edges: the day the clocks change is 23 / 25 hours long', () => {
    // 8 Mar 2026: Vancouver springs forward (PST → PDT).
    const spring = parseDateRange('2026-03-08', '2026-03-08');
    expect(spring.gte.toISOString()).toBe('2026-03-08T08:00:00.000Z');
    expect(spring.lte.toISOString()).toBe('2026-03-09T06:59:59.999Z');
    // 2 Nov 2025: Vancouver falls back (PDT → PST), the last time it did.
    const fall = parseDateRange('2025-11-02', '2025-11-02');
    expect(fall.gte.toISOString()).toBe('2025-11-02T07:00:00.000Z');
    expect(fall.lte.toISOString()).toBe('2025-11-03T07:59:59.999Z');
  });

  test('parseDateRange: full ISO date-times are used exactly as given; another workspace zone is honoured', () => {
    const iso = parseDateRange('2026-11-01T00:00:00.000Z', '2026-11-01T12:30:00Z');
    expect(iso.gte.toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(iso.lte.toISOString()).toBe('2026-11-01T12:30:00.000Z');
    const toronto = parseDateRange('2026-11-30', '2026-11-30', 'America/Toronto');
    expect(toronto.gte.toISOString()).toBe('2026-11-30T05:00:00.000Z');
    expect(toronto.lte.toISOString()).toBe('2026-12-01T04:59:59.999Z');
  });

  test('custom status registry: custom terminal → null, custom Pending-base pauses, custom Open-base runs', () => {
    const statusSets = {
      terminal: new Set(['Resolved', 'Closed', 'Done']),
      pending: new Set(['Pending', 'Waiting on Customer']),
    };
    expect(deriveQueueState(tp({ status: 'Done' }), false, statusSets)).toBeNull();
    expect(deriveQueueState(tp({ status: 'Waiting on Customer', frDueBy: future }), false, statusSets)).toBeNull();
    expect(deriveQueueState(tp({ status: 'Waiting on Customer' }), true, statusSets)).toBe('requester_responded');
    expect(deriveQueueState(tp({ status: 'Triage', frDueBy: future }), false, statusSets)).toBe('response_due');
  });

  test('listTickets exposes `state` beside `stateChip` on every row with zero extra queries', async () => {
    jest.clearAllMocks();
    prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, internalDomains: [] });
    prismaMock.ticket.count.mockResolvedValue(2);
    prismaMock.ticket.findMany.mockResolvedValue([
      { id: 1, origin: 'ticketpulse', status: 'Open', assignedTechId: null, frDueBy: future, requester: null, tagLinks: [] },
      { id: 2, origin: 'freshservice', status: 'Open', assignedTechId: null, activitiesSyncedAt: null, requester: null, tagLinks: [] },
    ]);
    // _lastPublicEntryIncoming: ticket 1's last public entry is inbound.
    prismaMock.$queryRaw.mockResolvedValue([{ ticket_id: 1, incoming: true, author_type: 'requester' }]);
    prismaMock.assignmentPipelineRun.findMany = jest.fn().mockResolvedValue([]);
    prismaMock.ticketProposedReply = { findMany: jest.fn().mockResolvedValue([]) };
    prismaMock.ticketAssignmentEpisode.findMany = jest.fn().mockResolvedValue([]);

    const { items } = await ticketService.listTickets(1, {});
    expect(items.map((t) => [t.stateChip, t.state])).toEqual([
      ['response_due', 'requester_responded'],
      ['new', null], // FS-born with no activities sync → honest "—"
    ]);
    // Exactly one raw query (the shared last-entry lookup) — no new round trips.
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
  });

  // QA 12-03 #1 (review): a viewer the workspace hides AI from gets no `ai`
  // block, no AI lookups are run for them, and ?aiState=suggested is ignored.
  test('listTickets for a hidden viewer: aiState dropped, AI lookups skipped, ai null', async () => {
    const { invalidateAiSuggestionSetting } = await import('../src/services/aiSuggestionVisibility.js');
    invalidateAiSuggestionSetting();
    jest.clearAllMocks();
    prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, internalDomains: [] });
    prismaMock.ticket.count.mockResolvedValue(1);
    prismaMock.ticket.findMany.mockResolvedValue([
      { id: 1, origin: 'ticketpulse', status: 'Open', assignedTechId: null, requester: null, tagLinks: [] },
    ]);
    prismaMock.$queryRaw.mockResolvedValue([]);
    prismaMock.assignmentPipelineRun.findMany = jest.fn().mockResolvedValue([]);
    prismaMock.ticketProposedReply = { findMany: jest.fn().mockResolvedValue([]) };
    prismaMock.ticketAssignmentEpisode.findMany = jest.fn().mockResolvedValue([]);
    const savedConfig = prismaMock.assignmentConfig;
    prismaMock.assignmentConfig = { findUnique: jest.fn().mockResolvedValue({ aiSuggestionsForBasic: false }) };
    try {
      const standard = { kind: 'member', role: 'viewer', workspaceRole: 'viewer', email: 'stan@example.com' };
      const { items } = await ticketService.listTickets(1, { aiState: 'suggested' }, { actor: standard });
      expect(items[0].ai).toBeNull();
      expect(items[0].aiBypass).toBeNull();
      // The "awaiting AI approval" clause never reached the query.
      expect(JSON.stringify(prismaMock.ticket.findMany.mock.calls[0][0].where)).not.toMatch(/pending_review/);
      // Neither AI lookup ran (both read assignment_pipeline_runs).
      expect(prismaMock.assignmentPipelineRun.findMany).not.toHaveBeenCalled();

      // A reviewer keeps the filter.
      prismaMock.ticket.findMany.mockClear();
      const reviewer = { kind: 'member', role: 'viewer', workspaceRole: 'reviewer', email: 'rae@example.com' };
      await ticketService.listTickets(1, { aiState: 'suggested' }, { actor: reviewer });
      expect(JSON.stringify(prismaMock.ticket.findMany.mock.calls[0][0].where)).toMatch(/pending_review/);
    } finally {
      prismaMock.assignmentConfig = savedConfig;
      invalidateAiSuggestionSetting();
    }
  });

  // QA 12-08 #5 (team-safe): below reviewer the row keeps the suggested names
  // in rank order but never a score; a reviewer keeps the scores.
  test('listTickets: a Standard member gets the suggestion without scores; a reviewer keeps them', async () => {
    const { invalidateAiSuggestionSetting } = await import('../src/services/aiSuggestionVisibility.js');
    invalidateAiSuggestionSetting();
    jest.clearAllMocks();
    prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, internalDomains: [] });
    prismaMock.ticket.count.mockResolvedValue(1);
    prismaMock.ticket.findMany.mockResolvedValue([
      { id: 1, origin: 'ticketpulse', status: 'Open', assignedTechId: null, requester: null, tagLinks: [] },
    ]);
    prismaMock.$queryRaw.mockResolvedValue([]);
    prismaMock.assignmentPipelineRun.findMany = jest.fn().mockImplementation(({ select }) => Promise.resolve(select?.recommendation ? [{
      id: 77, ticketId: 1, status: 'completed', decision: 'pending_review', createdAt: new Date(),
      recommendation: { recommendations: [{ techId: 4, techName: 'Rowan Example', score: 0.94 }, { techId: 5, techName: 'Sam Ortiz', score: 0.81 }] },
    }] : []));
    prismaMock.ticketProposedReply = { findMany: jest.fn().mockResolvedValue([]) };
    prismaMock.ticketAssignmentEpisode.findMany = jest.fn().mockResolvedValue([]);
    const savedConfig = prismaMock.assignmentConfig;
    prismaMock.assignmentConfig = { findUnique: jest.fn().mockResolvedValue({ aiSuggestionsForBasic: true, aiVisibilityLevel: 1 }) };
    try {
      const standard = { kind: 'member', role: 'viewer', workspaceRole: 'viewer', email: 'stan@example.com' };
      const { items } = await ticketService.listTickets(1, {}, { actor: standard });
      expect(items[0].ai).toMatchObject({ state: 'suggested', techName: 'Rowan Example', score: null });
      expect(items[0].ai.candidates.map((c) => [c.techName, c.score])).toEqual([['Rowan Example', null], ['Sam Ortiz', null]]);

      const reviewer = { kind: 'member', role: 'viewer', workspaceRole: 'reviewer', email: 'rae@example.com' };
      const { items: reviewed } = await ticketService.listTickets(1, {}, { actor: reviewer });
      expect(reviewed[0].ai.score).toBe(0.94);
    } finally {
      prismaMock.assignmentConfig = savedConfig;
      invalidateAiSuggestionSetting();
    }
  });
});

describe('ticketService.buildListWhere q matching', () => {
  test('free-text q matches subject, requester name, AND requester email (QA 08-04 #2)', async () => {
    const where = await ticketService.buildListWhere(1, { q: 'ana@bgc' });
    const qClause = where.AND.find((c) => Array.isArray(c.OR));
    expect(qClause.OR).toEqual([
      { subject: { contains: 'ana@bgc', mode: 'insensitive' } },
      { requester: { is: { name: { contains: 'ana@bgc', mode: 'insensitive' } } } },
      { requester: { is: { email: { contains: 'ana@bgc', mode: 'insensitive' } } } },
    ]);
  });

  test('numeric q still adds the ref matches alongside the text clauses', async () => {
    const where = await ticketService.buildListWhere(1, { q: '#1042' });
    const qClause = where.AND.find((c) => Array.isArray(c.OR));
    expect(qClause.OR).toEqual(expect.arrayContaining([
      { nativeNumber: 1042 },
      { freshserviceTicketId: 1042n },
      { requester: { is: { email: { contains: '#1042', mode: 'insensitive' } } } },
    ]));
  });
});

describe('ticketService.buildListWhere aiState=suggested (QA 10-16 #6)', () => {
  test('only unassigned, still-open, unparked tickets — the same set the stats chip counts', async () => {
    const where = await ticketService.buildListWhere(1, { aiState: 'suggested' });
    expect(where.AND).toEqual(expect.arrayContaining([
      { assignedTechId: null },
      { status: { in: expect.arrayContaining(['Open', 'Pending']) } },
      { parkedUntil: null },
      { pipelineRuns: { some: { status: 'completed', decision: 'pending_review' } } },
    ]));
    const statusClause = where.AND.find((c) => c.status);
    expect(statusClause.status.in).not.toContain('Closed');
    expect(statusClause.status.in).not.toContain('Resolved');
  });
});

describe('ticketService.buildListWhere createdWithin date window (QA 10-16 #7)', () => {
  const windowClause = (where) => (where.AND || []).find((c) => Array.isArray(c.OR) && c.OR.some((o) => o.createdAt));

  test('90d hides finished tickets created before the window; open work of any age stays', async () => {
    const where = await ticketService.buildListWhere(1, { createdWithin: '90d' });
    const clause = windowClause(where);
    expect(clause).toBeTruthy();
    const start = clause.OR[0].createdAt.gte;
    const expected = new Date(); expected.setHours(0, 0, 0, 0); expected.setDate(expected.getDate() - 90);
    expect(start.getTime()).toBe(expected.getTime());
    expect(clause.OR[1]).toEqual({ status: { in: expect.arrayContaining(['Open', 'Pending']) } });
  });

  test('"all", unknown values, explicit Created dates and created_* cards add no window', async () => {
    for (const q of [
      { createdWithin: 'all' }, { createdWithin: '12y' }, {},
      { createdWithin: '30d', createdFrom: '2026-01-01' },
      { createdWithin: '7d', segment: 'created_month' },
    ]) {
      expect(windowClause(await ticketService.buildListWhere(1, q))).toBeFalsy();
    }
  });
});

describe('ticketService.buildListWhere approval filter (16 Sep 2026)', () => {
  test('approval=pending → some approval still waiting (pending or info_requested)', async () => {
    const where = await ticketService.buildListWhere(1, { approval: 'pending' });
    expect(where.approvals).toEqual({ some: { status: { in: ['pending', 'info_requested'] } } });
  });

  test('approval=any ignores cancelled rows; approval=none means no live approval at all', async () => {
    expect((await ticketService.buildListWhere(1, { approval: 'any' })).approvals).toEqual({ some: { status: { notIn: ['cancelled'] } } });
    expect((await ticketService.buildListWhere(1, { approval: 'none' })).approvals).toEqual({ none: { status: { notIn: ['cancelled'] } } });
  });

  test('approvalCategory narrows to those categories, with or without a mode', async () => {
    expect((await ticketService.buildListWhere(1, { approval: 'approved', approvalCategory: '3,9' })).approvals)
      .toEqual({ some: { status: 'approved', approvalCategoryId: { in: [3, 9] } } });
    expect((await ticketService.buildListWhere(1, { approvalCategory: '3' })).approvals)
      .toEqual({ some: { status: { notIn: ['cancelled'] }, approvalCategoryId: { in: [3] } } });
    expect((await ticketService.buildListWhere(1, { approval: 'none', approvalCategory: '3' })).approvals)
      .toEqual({ none: { approvalCategoryId: { in: [3] }, status: { notIn: ['cancelled'] } } });
  });

  test('an unknown mode adds no approval clause', async () => {
    expect((await ticketService.buildListWhere(1, { approval: 'sideways' })).approvals).toBeUndefined();
    expect((await ticketService.buildListWhere(1, {})).approvals).toBeUndefined();
  });
});

describe('ticketService custom workspace statuses (Phase 8a)', () => {
  const CUSTOM_ROWS = [
    { id: 1, workspaceId: 1, name: 'Open', baseStatus: 'Open', sortOrder: 0, isSystem: true, isActive: true },
    { id: 2, workspaceId: 1, name: 'Pending', baseStatus: 'Pending', sortOrder: 1, isSystem: true, isActive: true },
    { id: 3, workspaceId: 1, name: 'Resolved', baseStatus: 'Resolved', sortOrder: 2, isSystem: true, isActive: true },
    { id: 4, workspaceId: 1, name: 'Closed', baseStatus: 'Closed', sortOrder: 3, isSystem: true, isActive: true },
    { id: 5, workspaceId: 1, name: 'Waiting on vendor', baseStatus: 'Pending', sortOrder: 4, isSystem: false, isActive: true },
    { id: 6, workspaceId: 1, name: 'Fixed', baseStatus: 'Resolved', sortOrder: 5, isSystem: false, isActive: true },
  ];

  const nativeTicket = {
    id: 501,
    workspaceId: 1,
    origin: 'ticketpulse',
    nativeNumber: 1042,
    freshserviceTicketId: null,
    subject: 'Laptop will not boot',
    status: 'Open',
    priority: 3,
    createdAt: new Date('2026-07-01T10:00:00Z'),
    assignedTechId: 7,
    resolutionTimeSeconds: null,
    resolvedAt: null,
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
    assignedTech: { id: 7, name: 'Terry Tech' },
    internalCategory: null,
    internalSubcategory: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    invalidateStatusCache();
    prismaMock.ticketStatusDefinition.findMany.mockResolvedValue(CUSTOM_ROWS);
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({
      ...nativeTicket, ...data, assignedTech: nativeTicket.assignedTech,
    }));
    prismaMock.ticketAssignmentEpisode.create.mockResolvedValue({ id: 2 });
    prismaMock.ticketAssignmentEpisode.updateMany.mockResolvedValue({ count: 1 });
    ticketActivityRepositoryMock.create.mockResolvedValue({});
    lifecycleMock.emitTicketLifecycleNotifications.mockResolvedValue({ status: 'completed' });
    mirrorServiceMock.enqueueFieldSync.mockResolvedValue({ id: 2 });
  });

  test('changeStatus accepts a custom Pending-base status: no resolution stamps, episode stays open', async () => {
    const result = await ticketService.changeStatus(501, 1, 'Waiting on vendor', actor);

    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { status: 'Waiting on vendor', mirrorState: 'pending' },
    }));
    // Not terminal: the active assignment episode is untouched.
    expect(prismaMock.ticketAssignmentEpisode.updateMany).not.toHaveBeenCalled();
    expect(result.changed).toBe(true);
  });

  test('changeStatus normalizes casing to the stored label', async () => {
    await ticketService.changeStatus(501, 1, 'waiting ON vendor', actor);
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'Waiting on vendor' }),
    }));
  });

  test('a custom Resolved-base status ("Fixed") stamps resolution fields and closes the episode', async () => {
    await ticketService.changeStatus(501, 1, 'Fixed', actor);

    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'Fixed',
        resolvedAt: expect.any(Date),
        resolutionTimeSeconds: expect.any(Number),
      }),
    }));
    expect(prismaMock.ticketAssignmentEpisode.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ endMethod: 'closed' }),
    }));
  });

  test('reopening FROM a custom Resolved-base status clears resolution fields and restarts the episode', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({
      ...nativeTicket, status: 'Fixed', resolvedAt: new Date(), resolutionTimeSeconds: 3600,
    });

    await ticketService.changeStatus(501, 1, 'Open', actor);

    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'Open', resolvedAt: null, closedAt: null, resolutionTimeSeconds: null }),
    }));
    expect(prismaMock.ticketAssignmentEpisode.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ technicianId: 7, startedAt: expect.any(Date) }),
    }));
  });

  test('changeStatus rejects labels outside the workspace registry, naming the valid set', async () => {
    await expect(ticketService.changeStatus(501, 1, 'Bogus', actor)).rejects.toThrow(
      /Status must be one of: Open, Pending, Resolved, Closed, Waiting on vendor, Fixed/,
    );
  });

  test('createTicket accepts a custom Pending-base status but refuses terminal-base ones', async () => {
    prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, name: 'IT', isActive: true, nativeTicketingEnabled: true });
    requesterRepositoryMock.findByEmail.mockResolvedValue({ id: 40, name: 'Rita', email: 'rita@example.com', department: null, freshserviceId: null });
    noiseRuleServiceMock.evaluate.mockResolvedValue({ isNoise: false, ruleId: null });
    prismaMock.$queryRaw.mockResolvedValue([{ nextval: 1043 }]);
    prismaMock.ticket.create.mockImplementation(({ data }) => Promise.resolve({
      id: 502, ...data, requester: { id: 40, name: 'Rita', email: 'rita@example.com' }, assignedTech: null, internalCategory: null, internalSubcategory: null,
    }));

    await expect(ticketService.createTicket(1, {
      subject: 'Born done?', requesterEmail: 'rita@example.com', status: 'Fixed',
    }, actor)).rejects.toThrow(/Open- or Pending-based/);

    await ticketService.createTicket(1, {
      subject: 'Waiting from the start', requesterEmail: 'rita@example.com', status: 'waiting on vendor',
    }, actor);
    expect(prismaMock.ticket.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'Waiting on vendor' }),
    }));
  });

  test('getMeta serves the workspace status registry as rich objects (active only)', async () => {
    prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, name: 'IT', isActive: true, nativeTicketingEnabled: true });
    prismaMock.group.findMany.mockResolvedValue([]);
    prismaMock.technician.findMany.mockResolvedValue([]);
    prismaMock.competencyCategory.findMany.mockResolvedValue([]);
    prismaMock.ticket.groupBy.mockResolvedValue([]);
    prismaMock.ticket.count.mockResolvedValue(0);
    const approvalCategoryMock = { findMany: jest.fn().mockResolvedValue([]) };
    const ticketTagMock = { findMany: jest.fn().mockResolvedValue([]) };
    const categoryGroupLinkMock = { findMany: jest.fn().mockResolvedValue([]) };
    prismaMock.approvalCategory = approvalCategoryMock;
    prismaMock.ticketTag = ticketTagMock;
    prismaMock.categoryGroupLink = categoryGroupLinkMock;

    const meta = await ticketService.getMeta(1);

    expect(meta.statuses).toEqual([
      { name: 'Open', baseStatus: 'Open', color: null, sortOrder: 0, isSystem: true, freshserviceStatusId: null },
      { name: 'Pending', baseStatus: 'Pending', color: null, sortOrder: 1, isSystem: true, freshserviceStatusId: null },
      { name: 'Resolved', baseStatus: 'Resolved', color: null, sortOrder: 2, isSystem: true, freshserviceStatusId: null },
      { name: 'Closed', baseStatus: 'Closed', color: null, sortOrder: 3, isSystem: true, freshserviceStatusId: null },
      { name: 'Waiting on vendor', baseStatus: 'Pending', color: null, sortOrder: 4, isSystem: false, freshserviceStatusId: null },
      { name: 'Fixed', baseStatus: 'Resolved', color: null, sortOrder: 5, isSystem: false, freshserviceStatusId: null },
    ]);
  });
});

describe('ticketService queue consumers resolve the workspace registry (Phase 8b)', () => {
  // 'Needs Rework' is the QA acceptance case: a custom Pending-base status
  // must keep counting as open everywhere.
  const ROWS_8B = [
    { id: 1, workspaceId: 1, name: 'Open', baseStatus: 'Open', sortOrder: 0, isSystem: true, isActive: true },
    { id: 2, workspaceId: 1, name: 'Pending', baseStatus: 'Pending', sortOrder: 1, isSystem: true, isActive: true },
    { id: 3, workspaceId: 1, name: 'Resolved', baseStatus: 'Resolved', sortOrder: 2, isSystem: true, isActive: true },
    { id: 4, workspaceId: 1, name: 'Closed', baseStatus: 'Closed', sortOrder: 3, isSystem: true, isActive: true },
    { id: 5, workspaceId: 1, name: 'Needs Rework', baseStatus: 'Pending', sortOrder: 4, isSystem: false, isActive: true },
    { id: 6, workspaceId: 1, name: 'In Triage', baseStatus: 'Open', sortOrder: 5, isSystem: false, isActive: true },
    { id: 7, workspaceId: 1, name: 'Fixed', baseStatus: 'Resolved', sortOrder: 6, isSystem: false, isActive: true },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    invalidateStatusCache();
    prismaMock.ticketStatusDefinition.findMany.mockResolvedValue(ROWS_8B);
    prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, internalDomains: [] });
  });

  test('open segment scope includes every Open/Pending-BASE name (custom included)', async () => {
    const where = await ticketService.buildListWhere(1, { segment: 'open' });
    expect(where.status).toEqual({ in: ['Open', 'Pending', 'Needs Rework', 'In Triage'] });
  });

  test('resolved segment scope includes custom terminal-base names', async () => {
    const where = await ticketService.buildListWhere(1, { segment: 'resolved' });
    expect(where.status).toEqual({ in: ['Resolved', 'Closed', 'Fixed'] });
  });

  // QA 11-02 #1: a Closed card for workspaces that retired Resolved.
  test('closed segment scope is Closed-BASE only', async () => {
    const where = await ticketService.buildListWhere(1, { segment: 'closed' });
    expect(where.status).toEqual({ in: ['Closed'] });
  });

  test('getQueueStats counts closed with the same Closed-base scope as the segment', async () => {
    prismaMock.ticket.count.mockResolvedValue(0);
    prismaMock.ticket.groupBy.mockResolvedValue([]);
    prismaMock.$queryRaw.mockResolvedValue([]);
    const stats = await ticketService.getQueueStats(1);
    const countWheres = prismaMock.ticket.count.mock.calls.map((c) => c[0].where);
    expect(countWheres).toContainEqual(expect.objectContaining({ status: { in: ['Closed'] }, isNoise: false, workspaceId: 1 }));
    expect(stats.closed).toBe(0);
  });

  test('due/overdue segments stay Open-BASE only (Pending-base pauses the clock)', async () => {
    const where = await ticketService.buildListWhere(1, { segment: 'overdue' });
    expect(where.status).toEqual({ in: ['Open', 'In Triage'] });
  });

  test('due-bucket facet only nags Open-BASE names', async () => {
    const where = await ticketService.buildListWhere(1, { due: 'overdue' });
    const dueClause = where.AND.find((c) => Array.isArray(c.OR));
    expect(dueClause.OR[0]).toEqual({ dueBy: { lt: expect.any(Date) }, status: { in: ['Open', 'In Triage'] } });
  });

  test('getQueueStats counts custom statuses under their base (open/resolved/dueToday)', async () => {
    prismaMock.ticket.count.mockResolvedValue(0);
    prismaMock.ticket.groupBy.mockResolvedValue([]);
    prismaMock.$queryRaw.mockResolvedValue([]);

    await ticketService.getQueueStats(1);

    const countWheres = prismaMock.ticket.count.mock.calls.map((c) => c[0].where);
    // open count: every Open/Pending-base name
    expect(countWheres).toContainEqual(expect.objectContaining({
      status: { in: ['Open', 'Pending', 'Needs Rework', 'In Triage'] }, isNoise: false, workspaceId: 1,
    }));
    // resolved count: terminal-base names incl. 'Fixed'
    expect(countWheres).toContainEqual(expect.objectContaining({
      status: { in: ['Resolved', 'Closed', 'Fixed'] },
    }));
    // dueToday/overdue: Open-base only
    const dueWheres = countWheres.filter((w) => Array.isArray(w?.OR));
    expect(dueWheres.length).toBeGreaterThanOrEqual(2);
    for (const w of dueWheres.slice(0, 2)) {
      expect(w.status).toEqual({ in: ['Open', 'In Triage'] });
    }
  });

  // Perf (1 Oct 2026): the plain counts come from ONE filtered scan; the
  // per-count queries above are only the fallback. Checked identical on prod.
  test('getQueueStats reads the plain counts from one scan, with the same status scopes', async () => {
    prismaMock.ticket.count.mockResolvedValue(7);
    prismaMock.ticket.groupBy.mockResolvedValue([{ assignedTechId: 5, _count: { _all: 2 } }]);
    const scanRow = {
      all: 30, openCount: 12, unassigned: 3, dueToday: 1, overdue: 2, resolved: 9, closed: 8, deleted: 1, noise: 4,
      createdThisWeek: 5, createdThisMonth: 6, createdThisYear: 20, parked: 2, parkedWakingWeek: 1,
    };
    prismaMock.$queryRaw.mockImplementation(async (strings) => (
      String(strings?.join?.('') || '').includes('FILTER') ? [scanRow] : []
    ));

    const stats = await ticketService.getQueueStats(1);

    expect(stats).toMatchObject({
      all: 30, open: 12, unassigned: 3, dueToday: 1, overdue: 2, resolved: 9, closed: 8, deleted: 1, noise: 4,
      createdThisWeek: 5, createdThisMonth: 6, createdThisYear: 20, parked: 2, parkedWakingWeek: 1, byTechnician: { 5: 2 },
    });
    // Only the relation count (awaiting AI approval) still uses ticket.count.
    expect(prismaMock.ticket.count).toHaveBeenCalledTimes(1);
    const scanCall = prismaMock.$queryRaw.mock.calls.find(([strings]) => String(strings.join('')).includes('FILTER'));
    const values = scanCall.slice(1);
    expect(values).toEqual(expect.arrayContaining([
      ['Open', 'Pending', 'Needs Rework', 'In Triage'],
      ['Open', 'In Triage'],
      ['Resolved', 'Closed', 'Fixed'],
      ['Closed'],
      1,
    ]));
  });

  // Perf (2 Oct 2026): the counts are shared per workspace for a short TTL,
  // one recompute serves concurrent asks, and a ticket change forces the next
  // ask to recompute.
  test('getQueueStats: cached per workspace, shared while computing, refreshed after a ticket change', async () => {
    const { markQueueStatsDirty } = await import('../src/services/ticketService.js');
    prismaMock.ticket.count.mockResolvedValue(0);
    prismaMock.ticket.groupBy.mockResolvedValue([]);
    let scans = 0;
    prismaMock.$queryRaw.mockImplementation(async (strings) => {
      if (!String(strings?.join?.('') || '').includes('FILTER')) return [];
      scans += 1;
      return [{ all: scans, openCount: 1, unassigned: 0, dueToday: 0, overdue: 0, resolved: 0, deleted: 0, noise: 0, createdThisWeek: 0, createdThisMonth: 0, createdThisYear: 0, parked: 0, parkedWakingWeek: 0 }];
    });
    ticketService.queueStatsTtlMs = 15_000;
    // Full recompute on every change (the perf Phase 1 history floor is
    // covered in perfPhase1Tickets.test.js).
    ticketService.queueStatsHistoryFloorMs = 0;
    try {
      markQueueStatsDirty(42);
      const [a, b] = await Promise.all([ticketService.getQueueStats(42), ticketService.getQueueStats(42)]);
      expect(scans).toBe(1);
      expect(a.all).toBe(1);
      expect(b.all).toBe(1);
      expect((await ticketService.getQueueStats(42)).all).toBe(1); // cached
      expect(scans).toBe(1);
      ticketService._broadcast(42, 'updated', { id: 9, origin: 'ticketpulse', status: 'Open' });
      expect((await ticketService.getQueueStats(42)).all).toBe(2); // recomputed after the change
      expect(scans).toBe(2);
      // Another workspace is independent.
      markQueueStatsDirty(43);
      expect((await ticketService.getQueueStats(43)).all).toBe(3);
    } finally {
      ticketService.queueStatsTtlMs = undefined;
      ticketService.queueStatsHistoryFloorMs = undefined;
    }
  });

  test('registry lookups are served from the statusService cache — one DB read per request burst', async () => {
    prismaMock.ticket.count.mockResolvedValue(0);
    prismaMock.ticket.groupBy.mockResolvedValue([]);
    prismaMock.$queryRaw.mockResolvedValue([]);

    await ticketService.getQueueStats(1);
    await ticketService.buildListWhere(1, { segment: 'open' });
    await ticketService.buildListWhere(1, { due: 'overdue,today' });

    // getQueueStats alone resolves 3 base scopes + the awaiting SQL — the
    // registry must be read ONCE, not per lookup (hot-path contract).
    expect(prismaMock.ticketStatusDefinition.findMany).toHaveBeenCalledTimes(1);
  });
});

// Phase 8c: FS write-back accepts workspace custom statuses, mapping to an FS
// code via the label's BASE status; unmappable labels are rejected instead of
// the old silent Open(2) fallback; resolution stamps key on the base.
describe('ticketService.updateFsTicket (custom statuses via baseStatus)', () => {
  const REGISTRY_8C = [
    { id: 1, workspaceId: 1, name: 'Open', baseStatus: 'Open', sortOrder: 0, isSystem: true, isActive: true },
    { id: 2, workspaceId: 1, name: 'Pending', baseStatus: 'Pending', sortOrder: 1, isSystem: true, isActive: true },
    { id: 3, workspaceId: 1, name: 'Resolved', baseStatus: 'Resolved', sortOrder: 2, isSystem: true, isActive: true },
    { id: 4, workspaceId: 1, name: 'Closed', baseStatus: 'Closed', sortOrder: 3, isSystem: true, isActive: true },
    { id: 5, workspaceId: 1, name: 'Needs Rework', baseStatus: 'Pending', sortOrder: 4, isSystem: false, isActive: true },
    { id: 6, workspaceId: 1, name: 'Fixed', baseStatus: 'Resolved', sortOrder: 5, isSystem: false, isActive: true },
  ];

  const fsBorn8c = {
    id: 701,
    workspaceId: 1,
    origin: 'freshservice',
    nativeNumber: null,
    freshserviceTicketId: BigInt(231500),
    subject: 'Custom status write-back',
    status: 'Open',
    priority: 3,
    createdAt: new Date('2026-08-01T10:00:00Z'),
    assignedTechId: null,
    firstAssignedAt: null,
    resolvedAt: null,
    closedAt: null,
    internalCategoryId: null,
    internalSubcategoryId: null,
    tpSkill: null,
    tpSubskill: null,
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
    assignedTech: null,
    internalCategory: null,
    internalSubcategory: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    invalidateStatusCache();
    prismaMock.ticketStatusDefinition.findMany.mockResolvedValue(REGISTRY_8C);
    prismaMock.workspace.findUnique.mockResolvedValue({
      id: 1, name: 'IT', isActive: true, tpSkillCustomField: 'tp_skill', tpSubskillCustomField: 'tp_subskill',
    });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...fsBorn8c });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({
      ...fsBorn8c, ...data, assignedTech: null,
    }));
    ticketActivityRepositoryMock.create.mockResolvedValue({});
  });

  afterAll(() => {
    invalidateStatusCache();
  });

  test('custom Pending-base status ships its base FS code (3) and stores the label locally', async () => {
    fsClientMock.updateTicketFields.mockResolvedValue({ status: 3, updated_at: '2026-08-05T10:00:00Z' });

    const result = await ticketService.updateFsTicket(701, 1, { status: 'Needs Rework' }, actor);

    expect(fsClientMock.updateTicketFields).toHaveBeenCalledWith(231500, expect.objectContaining({ status: 3 }));
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'Needs Rework' }),
    }));
    // Pending-base: no resolution stamps.
    const patch = prismaMock.ticket.update.mock.calls[0][0].data;
    expect(patch.resolvedAt).toBeUndefined();
    expect(patch.closedAt).toBeUndefined();
    expect(result.synced).toEqual(['status']);
  });

  test('custom Resolved-base status maps to 4 and stamps resolvedAt (base-aware terminal)', async () => {
    fsClientMock.updateTicketFields.mockResolvedValue({ status: 4, updated_at: '2026-08-05T10:00:00Z' });

    await ticketService.updateFsTicket(701, 1, { status: 'Fixed' }, actor);

    expect(fsClientMock.updateTicketFields).toHaveBeenCalledWith(231500, expect.objectContaining({ status: 4 }));
    const patch = prismaMock.ticket.update.mock.calls[0][0].data;
    expect(patch.status).toBe('Fixed');
    expect(patch.resolvedAt).toBeInstanceOf(Date);
    expect(patch.closedAt).toBeUndefined(); // Resolved base, not Closed
  });

  test('input is normalized case-insensitively against the registry', async () => {
    fsClientMock.updateTicketFields.mockResolvedValue({ status: 3, updated_at: '2026-08-05T10:00:00Z' });

    await ticketService.updateFsTicket(701, 1, { status: 'needs rework' }, actor);

    const patch = prismaMock.ticket.update.mock.calls[0][0].data;
    expect(patch.status).toBe('Needs Rework');
  });

  test('unknown statuses are rejected naming the workspace vocabulary — nothing reaches FS', async () => {
    await expect(ticketService.updateFsTicket(701, 1, { status: 'Bogus' }, actor))
      .rejects.toThrow(/Status must be one of: .*Needs Rework/);
    expect(fsClientMock.updateTicketFields).not.toHaveBeenCalled();
  });

  test('re-applying the current label stays a no-op (idempotent retry, QA 231648)', async () => {
    const result = await ticketService.updateFsTicket(701, 1, { status: 'Open' }, actor);
    expect(result.noChanges).toBe(true);
    expect(fsClientMock.updateTicketFields).not.toHaveBeenCalled();
  });
});

// Phase 8c: sort=status ranks by BASE rank then the workspace's sortOrder —
// custom statuses slot into their lifecycle stage instead of after Closed.
describe('ticketService sort=status with custom statuses (Phase 8c)', () => {
  const REGISTRY_SORT = [
    { id: 1, workspaceId: 1, name: 'Open', baseStatus: 'Open', sortOrder: 0, isSystem: true, isActive: true },
    { id: 2, workspaceId: 1, name: 'Pending', baseStatus: 'Pending', sortOrder: 1, isSystem: true, isActive: true },
    { id: 3, workspaceId: 1, name: 'Resolved', baseStatus: 'Resolved', sortOrder: 2, isSystem: true, isActive: true },
    { id: 4, workspaceId: 1, name: 'Closed', baseStatus: 'Closed', sortOrder: 3, isSystem: true, isActive: true },
    { id: 5, workspaceId: 1, name: 'Needs Rework', baseStatus: 'Pending', sortOrder: 4, isSystem: false, isActive: true },
    { id: 6, workspaceId: 1, name: 'Fixed', baseStatus: 'Resolved', sortOrder: 5, isSystem: false, isActive: true },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    invalidateStatusCache();
    prismaMock.ticketStatusDefinition.findMany.mockResolvedValue(REGISTRY_SORT);
    prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, internalDomains: [] });
    prismaMock.ticket.count.mockResolvedValue(0);
    prismaMock.ticket.findMany.mockResolvedValue([]);
    prismaMock.$queryRaw.mockResolvedValue([]);
  });

  afterAll(() => invalidateStatusCache());

  test('customs bucket into their base stage; unknown legacy labels trail their heuristic base; Deleted sorts last', async () => {
    prismaMock.ticket.groupBy.mockResolvedValueOnce([
      { status: 'Deleted', _count: { _all: 1 } },
      { status: 'Fixed', _count: { _all: 1 } },
      { status: 'Closed', _count: { _all: 1 } },
      { status: 'Needs Rework', _count: { _all: 1 } },
      { status: 'Waiting on Customer', _count: { _all: 1 } }, // registry-unknown, heuristic Pending
      { status: 'Open', _count: { _all: 1 } },
      { status: 'Pending', _count: { _all: 1 } },
      { status: 'Resolved', _count: { _all: 1 } },
    ]).mockResolvedValueOnce([]); // nothing parked

    await ticketService.listTickets(1, { sort: 'status', dir: 'asc', pageSize: 25 });

    const sliceOrder = prismaMock.ticket.findMany.mock.calls
      .map(([args]) => args.where.AND[1].status);
    expect(sliceOrder).toEqual([
      'Open',
      'Pending', 'Needs Rework', 'Waiting on Customer',
      'Resolved', 'Fixed',
      'Closed',
      'Deleted',
    ]);
  });
});

// QA 08-06 #5 — plain-text descriptions must survive intake with angle-bracket
// tokens intact (<Processed> was eaten by the bare tag-stripping regex).
describe('ticketService plain-text descriptions (QA 08-06 #5)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    armCreateDefaults();
  });

  // Fraser's exact shape: a Power Automate plain-text body with a bracketed
  // status token.
  const FRASER_DESCRIPTION = 'Approval request update from Power Automate\nStatus changed to <Processed>\nRecord ID: 1260';

  test('createTicket keeps <Processed> in descriptionText and escapes it into the HTML rendering', async () => {
    await ticketService.createTicket(1, {
      subject: 'Approval request update',
      description: FRASER_DESCRIPTION,
      requesterEmail: 'rita@example.com',
    }, actor);

    const { data } = prismaMock.ticket.create.mock.calls[0][0];
    // Raw text (brackets intact) is the workflow-variable / API source.
    expect(data.descriptionText).toBe(FRASER_DESCRIPTION);
    expect(data.descriptionText).toContain('<Processed>');
    // The stored HTML rendering escapes the token and converts newlines.
    expect(data.description).toContain('&lt;Processed&gt;');
    expect(data.description).toContain('<br>');
    expect(data.description).not.toContain('<Processed>');
  });

  // 1 Oct 2026 (TP-1742): "TEst&nbsp;" has an entity but no tags — it used
  // to be stored verbatim as text and double-escaped (&amp;nbsp;) as HTML.
  test('plain text carrying entities is decoded, not double-escaped', async () => {
    await ticketService.createTicket(1, {
      subject: 'Test Approval Ticket2',
      description: 'TEst&nbsp;and R&amp;D',
      requesterEmail: 'rita@example.com',
    }, actor);
    const { data } = prismaMock.ticket.create.mock.calls[0][0];
    expect(data.descriptionText).toBe('TEst and R&D');
    expect(data.description).toBe('TEst and R&amp;D');
    expect(data.description).not.toContain('&amp;nbsp;');
  });

  test('real HTML keeps the historical behavior (html stored, text stripped)', async () => {
    await ticketService.createTicket(1, {
      subject: 'Laptop will not boot',
      description: '<p>Screen stays <strong>black</strong></p>',
      requesterEmail: 'rita@example.com',
    }, actor);

    const { data } = prismaMock.ticket.create.mock.calls[0][0];
    expect(data.description).toBe('<p>Screen stays <strong>black</strong></p>');
    expect(data.descriptionText).toBe('Screen stays black');
  });

  test('updateTicketFields applies the same detector on edits', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({
      id: 501, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1042,
      freshserviceTicketId: null, subject: 'Approval request update', status: 'Open',
      priority: 2, description: null, descriptionText: null,
      internalCategoryId: null, internalSubcategoryId: null, groupId: null, internalGroupId: null,
      requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
      assignedTech: null, internalCategory: null, internalSubcategory: null,
    });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({ id: 501, ...data }));
    ticketActivityRepositoryMock.create.mockResolvedValue({});

    await ticketService.updateTicketFields(501, 1, { description: FRASER_DESCRIPTION }, actor);

    const { data } = prismaMock.ticket.update.mock.calls[0][0];
    expect(data.descriptionText).toBe(FRASER_DESCRIPTION);
    expect(data.description).toContain('&lt;Processed&gt;');
  });
});

// QA 08-06 #1 — workspace default internal group for new tickets.
describe('ticketService workspace default group (QA 08-06 #1)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    armCreateDefaults();
  });

  function armWorkspaceDefault(defaultInternalGroupId) {
    prismaMock.workspace.findUnique.mockResolvedValue({
      id: 1, name: 'IT', isActive: true, nativeTicketingEnabled: true, defaultInternalGroupId,
    });
  }

  test('applied when the caller sends neither groupId nor internalGroupId', async () => {
    armWorkspaceDefault(9);
    prismaMock.group.findFirst.mockResolvedValue({ id: 9, isActive: true });

    await ticketService.createTicket(1, {
      subject: 'Printer out of toner',
      requesterEmail: 'rita@example.com',
    }, actor);

    expect(prismaMock.group.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 9, workspaceId: 1, origin: 'local' }),
    }));
    const { data } = prismaMock.ticket.create.mock.calls[0][0];
    expect(data.internalGroupId).toBe(9);
  });

  test('NOT applied when the caller sends an internal group (override wins)', async () => {
    armWorkspaceDefault(9);
    prismaMock.group.findFirst.mockResolvedValue({ id: 5, isActive: true });

    await ticketService.createTicket(1, {
      subject: 'Printer out of toner',
      requesterEmail: 'rita@example.com',
      internalGroupId: 5,
    }, actor);

    const { data } = prismaMock.ticket.create.mock.calls[0][0];
    expect(data.internalGroupId).toBe(5);
    // The default id was never validated — only the explicit one.
    const validatedIds = prismaMock.group.findFirst.mock.calls.map(([args]) => args.where.id);
    expect(validatedIds).toEqual([5]);
  });

  test('NOT applied when the caller sends a FreshService group', async () => {
    armWorkspaceDefault(9);
    prismaMock.group.findFirst.mockImplementation(({ where }) => Promise.resolve(
      where.freshserviceId !== undefined
        ? { id: 3, name: 'Service Desk', isActive: true }
        : null,
    ));

    await ticketService.createTicket(1, {
      subject: 'Printer out of toner',
      requesterEmail: 'rita@example.com',
      groupId: 1000210021,
    }, actor);

    const { data } = prismaMock.ticket.create.mock.calls[0][0];
    expect(data.groupId).toBe(BigInt(1000210021));
    expect(data.internalGroupId).toBeNull();
  });

  test('an invalid default is ignored with a log — creation still succeeds', async () => {
    armWorkspaceDefault(999);
    prismaMock.group.findFirst.mockResolvedValue(null); // deleted / wrong workspace

    const result = await ticketService.createTicket(1, {
      subject: 'Printer out of toner',
      requesterEmail: 'rita@example.com',
    }, actor);

    expect(result.displayRef).toBe('TP-1042');
    const { data } = prismaMock.ticket.create.mock.calls[0][0];
    expect(data.internalGroupId).toBeNull();
  });

  test('no default configured — behavior unchanged (null group)', async () => {
    await ticketService.createTicket(1, {
      subject: 'Printer out of toner',
      requesterEmail: 'rita@example.com',
    }, actor);

    expect(prismaMock.group.findFirst).not.toHaveBeenCalled();
    const { data } = prismaMock.ticket.create.mock.calls[0][0];
    expect(data.internalGroupId).toBeNull();
  });
});

describe('ticketService per-user signatures on reply sends (Mega 08-15 Phase D)', () => {
  const nativeTicket = {
    id: 501,
    workspaceId: 1,
    origin: 'ticketpulse',
    nativeNumber: 1042,
    freshserviceTicketId: null,
    subject: 'Laptop will not boot',
    status: 'Open',
    priority: 3,
    createdAt: new Date('2026-07-01T10:00:00Z'),
    assignedTechId: null,
    firstAssignedAt: null,
    firstPublicAgentReplyAt: null,
    resolutionTimeSeconds: null,
    resolvedAt: null,
    internalCategoryId: null,
    internalSubcategoryId: null,
    groupId: null,
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
    assignedTech: null,
    internalCategory: null,
    internalSubcategory: null,
  };
  const signatureRow = {
    id: 7,
    workspaceId: 1,
    ownerEmail: 'coord@example.com',
    enabled: true,
    html: '<p><strong>Cora Coordinator</strong><br>IT Service Desk</p>',
    text: 'Cora Coordinator\nIT Service Desk',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({ ...nativeTicket, ...data }));
    prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9001, ...data }));
    prismaMock.notificationDelivery.create.mockResolvedValue({});
    ticketActivityRepositoryMock.create.mockResolvedValue({});
    lifecycleMock.emitTicketLifecycleNotifications.mockResolvedValue({ status: 'completed' });
    sendgridMock.sendEmail.mockResolvedValue({ provider: 'sendgrid', providerMessageId: 'sg-1' });
  });

  test('TP-born reply: signature appends to the OUTBOUND email only — the stored thread entry stays clean', async () => {
    prismaMock.userEmailSignature.findUnique.mockResolvedValue(signatureRow);

    const { entry } = await ticketService.addReply(501, 1, { bodyHtml: '<p>Fixed it!</p>', bodyText: 'Fixed it!' }, actor);

    // The signature lookup keys on the ACTING agent's email in this workspace.
    expect(prismaMock.userEmailSignature.findUnique).toHaveBeenCalledWith({
      where: { workspaceId_ownerEmail: { workspaceId: 1, ownerEmail: 'coord@example.com' } },
    });
    // Outbound email carries body + separator + signature…
    expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      html: '<p style="margin-bottom:0">Fixed it!</p><br><p style="margin: 0"><strong>Cora Coordinator</strong><br>IT Service Desk</p>',
      text: expect.stringContaining('Fixed it!\n\n-- \nCora Coordinator'),
    }));
    // …while the persisted entry does NOT (decision: thread stays clean).
    expect(entry.bodyHtml).toBe('<p>Fixed it!</p>');
    expect(entry.bodyHtml).not.toContain('Cora Coordinator');
  });

  test('FS-born reply: signature rides the createReply body (FS emails the requester with it)', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9) });
    prismaMock.userEmailSignature.findUnique.mockResolvedValue(signatureRow);
    fsClientMock.createReply.mockResolvedValue({ conversation: { id: 42010 } });

    const { entry } = await ticketService.addReply(501, 1, { bodyHtml: '<p>Fixed it!</p>', bodyText: 'Fixed it!' }, actor);

    expect(fsClientMock.createReply).toHaveBeenCalledWith(
      9,
      // FS sends this itself, so the reading-pane paragraph spacing is added before it goes (31 Oct 2026).
      '<p style="margin-bottom:0;margin-top:1em">Fixed it!</p><br><p style="margin: 0"><strong>Cora Coordinator</strong><br>IT Service Desk</p>',
      { ccEmails: [], attachments: [] },
    );
    expect(entry.bodyHtml).toBe('<p>Fixed it!</p>');
  });

  test('internal notes never append the signature — either origin', async () => {
    prismaMock.userEmailSignature.findUnique.mockResolvedValue(signatureRow);
    await ticketService.addPrivateNote(501, 1, { bodyText: 'internal context' }, actor);
    // Notes skip the lookup entirely (replies-only decision).
    expect(prismaMock.userEmailSignature.findUnique).not.toHaveBeenCalled();

    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9) });
    fsClientMock.addNote.mockResolvedValue({ conversation: { id: 42011 } });
    await ticketService.addPrivateNote(501, 1, { bodyText: 'fs-born internal' }, actor);
    // The TP note marker carries the actor NAME — assert on the signature's
    // distinctive content instead.
    expect(fsClientMock.addNote).toHaveBeenCalledWith(9, expect.not.stringContaining('IT Service Desk'), expect.anything());
  });

  test('no append when the signature is disabled or absent', async () => {
    prismaMock.userEmailSignature.findUnique.mockResolvedValue({ ...signatureRow, enabled: false });
    await ticketService.addReply(501, 1, { bodyHtml: '<p>Fixed it!</p>', bodyText: 'Fixed it!' }, actor);
    expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ html: '<p>Fixed it!</p>' }));

    jest.clearAllMocks();
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({ ...nativeTicket, ...data }));
    prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9002, ...data }));
    prismaMock.notificationDelivery.create.mockResolvedValue({});
    sendgridMock.sendEmail.mockResolvedValue({ provider: 'sendgrid', providerMessageId: 'sg-2' });
    prismaMock.userEmailSignature.findUnique.mockResolvedValue(null);
    await ticketService.addReply(501, 1, { bodyHtml: '<p>Second try</p>', bodyText: 'Second try' }, actor);
    expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ html: '<p>Second try</p>' }));
  });

  // QA 10-13 #4 (TP-1886): the mail carried the signature, the conversation stopped at "Kind regards,".
  test('the entry remembers the signature that was mailed, beside a body that is still only the agent\'s words', async () => {
    prismaMock.userEmailSignature.findUnique.mockResolvedValue(signatureRow);
    const { entry } = await ticketService.addReply(501, 1, { bodyHtml: '<p>Fixed it!</p>', bodyText: 'Fixed it!' }, actor);
    expect(entry.rawPayload.sentSignature).toEqual({
      html: '<p style="margin: 0"><strong>Cora Coordinator</strong><br>IT Service Desk</p>',
      text: 'Cora Coordinator\nIT Service Desk',
    });
    // Exactly what left: the mail ends its own part with the stored signature, once.
    const mailed = sendgridMock.sendEmail.mock.calls[0][0].html;
    expect(mailed).toContain(`<br>${entry.rawPayload.sentSignature.html}`);
    expect(mailed.split('Cora Coordinator').length - 1).toBe(1);
    expect(entry.bodyHtml).toBe('<p>Fixed it!</p>');
    expect(entry.bodyText).toBe('Fixed it!');
  });

  test('nothing is remembered on a note, with no signature, or when the body already carries its own', async () => {
    prismaMock.userEmailSignature.findUnique.mockResolvedValue(signatureRow);
    const note = await ticketService.addPrivateNote(501, 1, { bodyText: 'internal context' }, actor);
    expect(note.entry.rawPayload?.sentSignature).toBeUndefined();

    const own = await ticketService.addReply(501, 1, { bodyHtml: '<p>Answer</p>', bodyText: 'Answer' }, actor, [], { signatureOverride: null });
    expect(own.entry.rawPayload?.sentSignature).toBeUndefined();

    prismaMock.userEmailSignature.findUnique.mockResolvedValue(null);
    const unsigned = await ticketService.addReply(501, 1, { bodyHtml: '<p>Plain</p>', bodyText: 'Plain' }, actor);
    expect(unsigned.entry.rawPayload?.sentSignature).toBeUndefined();
  });

  test('a signature lookup failure never blocks the reply (sends unsigned)', async () => {
    prismaMock.userEmailSignature.findUnique.mockRejectedValue(new Error('db hiccup'));
    const { entry, email } = await ticketService.addReply(501, 1, { bodyText: 'still goes out' }, actor);
    expect(email.sent).toBe(true);
    expect(entry.eventType).toBe('reply');
  });
});

// Phase MR (QA 08-26 #3) — "Also for" additional requesters = Ticket.ccEmails.
describe('ticketService "Also for" additional requesters (Phase MR)', () => {
  const nativeTicket = {
    id: 501,
    workspaceId: 1,
    origin: 'ticketpulse',
    nativeNumber: 1042,
    freshserviceTicketId: null,
    subject: 'Laptop will not boot',
    status: 'Open',
    priority: 3,
    createdAt: new Date('2026-08-26T10:00:00Z'),
    assignedTechId: null,
    firstPublicAgentReplyAt: null,
    internalCategoryId: null,
    internalSubcategoryId: null,
    groupId: null,
    internalGroupId: null,
    ccEmails: ['manager@example.com'],
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
    assignedTech: null,
    internalCategory: null,
    internalSubcategory: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({
      ...nativeTicket, ...data, requester: nativeTicket.requester, assignedTech: null,
    }));
    prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9001, ...data }));
    prismaMock.notificationDelivery.create.mockResolvedValue({});
    ticketActivityRepositoryMock.create.mockResolvedValue({});
    lifecycleMock.emitTicketLifecycleNotifications.mockResolvedValue({ status: 'completed' });
    sendgridMock.sendEmail.mockResolvedValue({ provider: 'sendgrid', providerMessageId: 'sg-1' });
    prismaMock.userEmailSignature.findUnique.mockResolvedValue(null);
  });

  test('MR1: PATCH ccEmails normalizes (trim/lowercase), dedupes, writes the list, audits cc_changed and queues the mirror', async () => {
    const result = await ticketService.updateTicketFields(501, 1, {
      ccEmails: [' Manager@Example.com ', 'assistant@example.com', 'MANAGER@example.com'],
    }, actor);

    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ ccEmails: ['manager@example.com', 'assistant@example.com'], mirrorState: 'pending' }),
    }));
    expect(ticketActivityRepositoryMock.create).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'cc_changed',
      details: expect.objectContaining({ from: ['manager@example.com'], to: ['manager@example.com', 'assistant@example.com'] }),
    }));
    // Not double-logged as a generic fields_updated entry.
    expect(ticketActivityRepositoryMock.create).not.toHaveBeenCalledWith(expect.objectContaining({ activityType: 'fields_updated' }));
    expect(mirrorServiceMock.enqueueFieldSync).toHaveBeenCalledWith(1, 501);
    expect(result.changed).toBe(true);
    expect(result.ccEmails).toEqual(['manager@example.com', 'assistant@example.com']);
  });

  test('MR1: a comma-separated string is accepted; [] clears the list', async () => {
    await ticketService.updateTicketFields(501, 1, { ccEmails: 'a@example.com; B@example.com' }, actor);
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ ccEmails: ['a@example.com', 'b@example.com'] }),
    }));

    jest.clearAllMocks();
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket });
    ticketActivityRepositoryMock.create.mockResolvedValue({});
    await ticketService.updateTicketFields(501, 1, { ccEmails: [] }, actor);
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ ccEmails: [] }),
    }));
    expect(ticketActivityRepositoryMock.create).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'cc_changed',
      details: expect.objectContaining({ from: ['manager@example.com'], to: [] }),
    }));
  });

  test('MR1: an invalid address rejects the whole PATCH; more than 10 (after dedupe) rejects; unknown keys still rejected (.strict)', async () => {
    await expect(ticketService.updateTicketFields(501, 1, { ccEmails: ['ok@example.com', 'not-an-email'] }, actor))
      .rejects.toThrow(/invalid email/i);
    const eleven = Array.from({ length: 11 }, (_, i) => `person${i}@example.com`);
    await expect(ticketService.updateTicketFields(501, 1, { ccEmails: eleven }, actor))
      .rejects.toThrow(/10/);
    // 11 entries that dedupe to 10 pass the cap.
    await ticketService.updateTicketFields(501, 1, { ccEmails: [...eleven.slice(0, 10), 'PERSON0@example.com'] }, actor);
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ ccEmails: eleven.slice(0, 10) }),
    }));
    await expect(ticketService.updateTicketFields(501, 1, { alsoFor: ['x@example.com'] }, actor)).rejects.toThrow();
    // Exactly one row write carried a cc list (the _audit lastRealActivityAt touch is the other update call).
    expect(prismaMock.ticket.update.mock.calls.filter((c) => c[0]?.data?.ccEmails !== undefined)).toHaveLength(1);
  });

  test('MR1: re-sending the same list (any order/case) is a no-op — no write, no audit, no mirror job', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, ccEmails: ['a@example.com', 'b@example.com'] });
    const result = await ticketService.updateTicketFields(501, 1, { ccEmails: ['B@example.com', 'a@example.com'] }, actor);
    expect(result.changed).toBe(false);
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
    expect(ticketActivityRepositoryMock.create).not.toHaveBeenCalled();
    expect(mirrorServiceMock.enqueueFieldSync).not.toHaveBeenCalled();
  });

  test('MR4: a public reply reaches ticket.ccEmails + composer cc, deduped, the requester never duplicated', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({
      ...nativeTicket, ccEmails: ['manager@example.com', 'rita@example.com'],
    });
    const { entry } = await ticketService.addReply(501, 1, {
      bodyText: 'Update for everyone',
      cc: ['Colleague@Example.com', 'manager@example.com', 'RITA@example.com'],
    }, actor);

    expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: ['rita@example.com'],
      cc: ['manager@example.com', 'colleague@example.com'],
    }));
    expect(prismaMock.notificationDelivery.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ ccRecipients: ['manager@example.com', 'colleague@example.com'] }),
    }));
    expect(entry.rawPayload).toEqual({ to_emails: ['rita@example.com'], cc_emails: ['manager@example.com', 'colleague@example.com'] });
  });

  test('MR4: a reply with NO composer cc still reaches the "Also for" list (server-side safety net); notes never do', async () => {
    await ticketService.addReply(501, 1, { bodyText: 'API client, no cc' }, actor);
    expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ cc: ['manager@example.com'] }));

    jest.clearAllMocks();
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket });
    prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9002, ...data }));
    const { entry } = await ticketService.addPrivateNote(501, 1, { bodyText: 'internal', cc: ['leak@example.com'] }, actor);
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
    expect(entry.rawPayload).toBeUndefined();
  });

  test('MR4: FS-born replies carry the union to FreshService (createReply ccEmails)', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({
      ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(231900), ccEmails: ['manager@example.com'],
    });
    fsClientMock.createReply.mockResolvedValue({ conversation: { id: 555 } });
    await ticketService.addReply(501, 1, { bodyText: 'fs reply', cc: ['colleague@example.com'] }, actor);
    expect(fsClientMock.createReply).toHaveBeenCalledWith(231900, expect.any(String), expect.objectContaining({
      ccEmails: ['manager@example.com', 'colleague@example.com'],
    }));
  });
});

describe('ticketService.updateFsTicket — "Also for" on FS-born tickets (Phase MR1, FS write-back seam)', () => {
  const fsBornTicket = {
    id: 601,
    workspaceId: 1,
    origin: 'freshservice',
    freshserviceTicketId: BigInt(231309),
    subject: 'Payment receipt',
    status: 'Open',
    priority: 3,
    createdAt: new Date('2026-08-01T10:00:00Z'),
    assignedTechId: null,
    ccEmails: [],
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
    assignedTech: null,
    internalCategory: null,
    internalSubcategory: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.workspace.findUnique.mockResolvedValue({
      id: 1, name: 'IT', isActive: true, tpSkillCustomField: 'tp_skill', tpSubskillCustomField: 'tp_subskill',
    });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...fsBornTicket });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({ ...fsBornTicket, ...data, assignedTech: null }));
    prismaMock.assignmentPipelineRun.findFirst.mockResolvedValue(null);
    ticketActivityRepositoryMock.create.mockResolvedValue({});
  });

  test('PUTs cc_emails to FreshService first, then mirrors the list locally once FS echoes it', async () => {
    fsClientMock.updateTicketFields.mockResolvedValue({ cc_emails: ['Manager@Example.com'], updated_at: '2026-08-26T10:00:00Z' });
    await ticketService.updateFsTicket(601, 1, { ccEmails: ['manager@example.com'] }, actor);

    expect(fsClientMock.updateTicketFields).toHaveBeenCalledWith(231309, { cc_emails: ['manager@example.com'] });
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ ccEmails: ['manager@example.com'] }),
    }));
    expect(ticketActivityRepositoryMock.create).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'fs_write_back',
      details: expect.objectContaining({ changes: expect.objectContaining({ ccEmails: { from: [], to: ['manager@example.com'] } }) }),
    }));
  });

  test('a silently-dropped cc_emails (FS 200 without it) changes NOTHING locally', async () => {
    fsClientMock.updateTicketFields.mockResolvedValue({ cc_emails: [], updated_at: '2026-08-26T10:00:00Z' });
    await expect(ticketService.updateFsTicket(601, 1, { ccEmails: ['manager@example.com'] }, actor))
      .rejects.toThrow(/did not accept: additional requesters/);
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
  });

  test('an invalid address is rejected before any FS call; the same list is a no-op', async () => {
    await expect(ticketService.updateFsTicket(601, 1, { ccEmails: ['nope'] }, actor)).rejects.toThrow(/invalid email/i);
    expect(fsClientMock.updateTicketFields).not.toHaveBeenCalled();

    prismaMock.ticket.findFirst.mockResolvedValue({ ...fsBornTicket, ccEmails: ['manager@example.com'] });
    const result = await ticketService.updateFsTicket(601, 1, { ccEmails: ['MANAGER@example.com'] }, actor);
    expect(result.noChanges).toBe(true);
    expect(fsClientMock.updateTicketFields).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Mega 08-30 Phase ET (edit ticket: requester / subject / description, both
// origins) + Phase MB5 (FS-born reopen correctness) + statusService lock.
// ---------------------------------------------------------------------------
describe('ticketService.updateTicketFields — requester change (Phase ET1)', () => {
  const nativeTicket = {
    id: 501,
    workspaceId: 1,
    origin: 'ticketpulse',
    nativeNumber: 1042,
    freshserviceTicketId: null,
    subject: 'Laptop will not boot',
    status: 'Open',
    priority: 3,
    createdAt: new Date('2026-08-01T10:00:00Z'),
    assignedTechId: null,
    requesterId: 40,
    dueBy: null,
    frDueBy: null,
    internalCategoryId: null,
    internalSubcategoryId: null,
    groupId: null,
    internalGroupId: null,
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
    assignedTech: null,
    internalCategory: null,
    internalSubcategory: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({
      ...nativeTicket, ...data, requester: nativeTicket.requester, assignedTech: null,
    }));
    ticketActivityRepositoryMock.create.mockResolvedValue({});
  });

  test('PATCH requesterId repoints the ticket, audits changes.requester {from,to} and broadcasts it', async () => {
    prismaMock.requester.findUnique.mockResolvedValue({ id: 41, name: 'Nadia New', email: 'nadia@example.com' });

    const result = await ticketService.updateTicketFields(501, 1, { requesterId: 41 }, actor);

    expect(prismaMock.requester.findUnique).toHaveBeenCalledWith({ where: { id: 41 } });
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ requesterId: 41, mirrorState: 'pending' }),
    }));
    expect(ticketActivityRepositoryMock.create).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'fields_updated',
      details: expect.objectContaining({
        changes: {
          requester: {
            from: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
            to: { id: 41, name: 'Nadia New', email: 'nadia@example.com' },
          },
        },
      }),
    }));
    expect(sseBroadcastMock).toHaveBeenCalledWith('ticket-change', expect.objectContaining({
      action: 'updated', ticketId: 501, changes: ['requester'],
    }), 1);
    expect(mirrorServiceMock.enqueueFieldSync).toHaveBeenCalledWith(1, 501);
    expect(result.changed).toBe(true);
  });

  test('requesterEmail resolves through the same ladder (known email → existing row, no create)', async () => {
    requesterRepositoryMock.findByEmail.mockResolvedValue({ id: 42, name: 'Known Person', email: 'known@example.com' });
    await ticketService.updateTicketFields(501, 1, { requesterEmail: 'Known@Example.com' }, actor);
    expect(requesterRepositoryMock.findByEmail).toHaveBeenCalledWith('known@example.com');
    expect(requesterRepositoryMock.createNative).not.toHaveBeenCalled();
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ requesterId: 42 }),
    }));
  });

  test('an unknown requesterId is a ValidationError before any write', async () => {
    prismaMock.requester.findUnique.mockResolvedValue(null);
    await expect(ticketService.updateTicketFields(501, 1, { requesterId: 999 }, actor))
      .rejects.toThrow(ValidationError);
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
    expect(ticketActivityRepositoryMock.create).not.toHaveBeenCalled();
  });

  test('re-sending the current requester is a no-op (no update, no audit)', async () => {
    prismaMock.requester.findUnique.mockResolvedValue({ id: 40, name: 'Rita Requester', email: 'rita@example.com' });
    const result = await ticketService.updateTicketFields(501, 1, { requesterId: 40 }, actor);
    expect(result.changed).toBe(false);
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
  });

  test('.strict() still rejects unknown keys', async () => {
    await expect(ticketService.updateTicketFields(501, 1, { requesterId: 41, bogus: true }, actor))
      .rejects.toThrow(ValidationError);
    expect(prismaMock.requester.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
  });

  test('subject + description + requester in ONE patch → one update, one fields_updated audit carrying all three', async () => {
    prismaMock.requester.findUnique.mockResolvedValue({ id: 41, name: 'Nadia New', email: 'nadia@example.com' });
    await ticketService.updateTicketFields(501, 1, {
      requesterId: 41, subject: 'Laptop boots to a black screen', description: '<p>Now with <b>detail</b></p>',
    }, actor);
    // One field patch (a later ticket.update may come from the fire-and-forget embedding refresh).
    const { data } = prismaMock.ticket.update.mock.calls[0][0];
    expect(data).toMatchObject({ requesterId: 41, subject: 'Laptop boots to a black screen', description: '<p>Now with <b>detail</b></p>', descriptionText: 'Now with detail' });
    const audit = ticketActivityRepositoryMock.create.mock.calls.find((c) => c[0].activityType === 'fields_updated')[0];
    expect(Object.keys(audit.details.changes).sort()).toEqual(['description', 'requester', 'subject']);
  });
});

describe('ticketService.updateFsTicket — subject / description / requester write-back (Phase ET2)', () => {
  const fsBornTicket = {
    id: 601,
    workspaceId: 1,
    origin: 'freshservice',
    nativeNumber: null,
    freshserviceTicketId: BigInt(231309),
    subject: 'Payment receipt',
    description: '<p>Old body</p>',
    descriptionText: 'Old body',
    status: 'Open',
    priority: 3,
    createdAt: new Date('2026-08-01T10:00:00Z'),
    assignedTechId: 3,
    requesterId: 40,
    resolvedAt: null,
    closedAt: null,
    internalCategoryId: null,
    internalSubcategoryId: null,
    tpSkill: null,
    tpSubskill: null,
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
    assignedTech: { id: 3, name: 'Ava Original' },
    internalCategory: null,
    internalSubcategory: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.workspace.findUnique.mockResolvedValue({
      id: 1, name: 'IT', isActive: true, tpSkillCustomField: 'tp_skill', tpSubskillCustomField: 'tp_subskill',
    });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...fsBornTicket });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({ ...fsBornTicket, ...data }));
    ticketActivityRepositoryMock.create.mockResolvedValue({});
  });

  test('subject: PUTs {ticket:{subject}} first, verifies the echo, then mirrors locally + audits fs_write_back', async () => {
    fsClientMock.updateTicketFields.mockResolvedValue({ subject: 'Payment receipt — June', updated_at: '2026-08-30T10:00:00Z' });

    const result = await ticketService.updateFsTicket(601, 1, { subject: 'Payment receipt — June' }, actor);

    expect(fsClientMock.updateTicketFields).toHaveBeenCalledWith(231309, { subject: 'Payment receipt — June' });
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ subject: 'Payment receipt — June' }),
    }));
    expect(ticketActivityRepositoryMock.create).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'fs_write_back',
      details: expect.objectContaining({ changes: { subject: { from: 'Payment receipt', to: 'Payment receipt — June' } } }),
    }));
    expect(result.synced).toEqual(['subject']);
  });

  test('subject echo mismatch → "did not accept: subject", ZERO local writes', async () => {
    fsClientMock.updateTicketFields.mockResolvedValue({ subject: 'Payment receipt', updated_at: '2026-08-30T10:00:00Z' });
    await expect(ticketService.updateFsTicket(601, 1, { subject: 'Payment receipt — June' }, actor))
      .rejects.toThrow(/did not accept: subject/);
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
    expect(ticketActivityRepositoryMock.create).not.toHaveBeenCalled();
    expect(sseBroadcastMock).not.toHaveBeenCalled();
  });

  test('description: goes up as HTML, verified as collapsed text against description_text (FS re-serializes HTML)', async () => {
    fsClientMock.updateTicketFields.mockResolvedValue({
      description: '<div>New   body with <strong>detail</strong></div>',
      description_text: 'New body with  detail',
      updated_at: '2026-08-30T10:00:00Z',
    });
    await ticketService.updateFsTicket(601, 1, { description: '<p>New body with <b>detail</b></p>' }, actor);
    expect(fsClientMock.updateTicketFields).toHaveBeenCalledWith(231309, { description: '<p>New body with <b>detail</b></p>' });
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ description: '<p>New body with <b>detail</b></p>', descriptionText: 'New body with detail' }),
    }));
  });

  test('description echo with different text → rejected, nothing local; echo without any description → accepted unverified', async () => {
    fsClientMock.updateTicketFields.mockResolvedValue({ description_text: 'Something else entirely', updated_at: '2026-08-30T10:00:00Z' });
    await expect(ticketService.updateFsTicket(601, 1, { description: '<p>New body</p>' }, actor))
      .rejects.toThrow(/did not accept: description/);
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();

    fsClientMock.updateTicketFields.mockResolvedValue({ updated_at: '2026-08-30T10:00:00Z' });
    const result = await ticketService.updateFsTicket(601, 1, { description: '<p>New body</p>' }, actor);
    expect(result.synced).toEqual(['description']);
  });

  test('requester: TP requester → FS requester_id, exact echo; no FS id → clear ValidationError and no PUT', async () => {
    prismaMock.requester.findUnique.mockResolvedValue({ id: 41, name: 'Nadia New', email: 'nadia@example.com', freshserviceId: BigInt(1002090777) });
    fsClientMock.updateTicketFields.mockResolvedValue({ requester_id: 1002090777, updated_at: '2026-08-30T10:00:00Z' });
    await ticketService.updateFsTicket(601, 1, { requesterId: 41 }, actor);
    expect(fsClientMock.updateTicketFields).toHaveBeenCalledWith(231309, { requester_id: 1002090777 });
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ requesterId: 41 }),
    }));
    expect(ticketActivityRepositoryMock.create).toHaveBeenCalledWith(expect.objectContaining({
      details: expect.objectContaining({ changes: expect.objectContaining({ requester: expect.objectContaining({ to: expect.objectContaining({ id: 41 }) }) }) }),
    }));

    jest.clearAllMocks();
    prismaMock.ticket.findFirst.mockResolvedValue({ ...fsBornTicket });
    prismaMock.requester.findUnique.mockResolvedValue({ id: 43, name: 'Local Only', email: 'local@example.com', freshserviceId: null });
    await expect(ticketService.updateFsTicket(601, 1, { requesterId: 43 }, actor))
      .rejects.toThrow(/Local Only has no FreshService requester record/);
    expect(fsClientMock.updateTicketFields).not.toHaveBeenCalled();
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
  });

  test('requester echo mismatch (FS kept the old requester) → rejected, nothing local', async () => {
    prismaMock.requester.findUnique.mockResolvedValue({ id: 41, name: 'Nadia New', email: 'nadia@example.com', freshserviceId: BigInt(1002090777) });
    fsClientMock.updateTicketFields.mockResolvedValue({ requester_id: 1002090001, updated_at: '2026-08-30T10:00:00Z' });
    await expect(ticketService.updateFsTicket(601, 1, { requesterId: 41 }, actor))
      .rejects.toThrow(/did not accept: requester/);
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
  });

  test('a too-short subject is refused before any FS call; the current subject is a no-op', async () => {
    await expect(ticketService.updateFsTicket(601, 1, { subject: 'ab' }, actor)).rejects.toThrow(ValidationError);
    expect(fsClientMock.updateTicketFields).not.toHaveBeenCalled();
    const result = await ticketService.updateFsTicket(601, 1, { subject: 'Payment receipt' }, actor);
    expect(result.noChanges).toBe(true);
  });
});

describe('ticketService.updateFsTicket — leaving a terminal status (Phase MB5)', () => {
  const closedFsTicket = {
    id: 601,
    workspaceId: 1,
    origin: 'freshservice',
    freshserviceTicketId: BigInt(231309),
    subject: 'Payment receipt',
    status: 'Closed',
    priority: 3,
    createdAt: new Date('2026-08-01T10:00:00Z'),
    assignedTechId: 3,
    requesterId: 40,
    resolvedAt: new Date('2026-08-02T10:00:00Z'),
    closedAt: new Date('2026-08-03T10:00:00Z'),
    resolutionTimeSeconds: 86400,
    internalCategoryId: null,
    internalSubcategoryId: null,
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
    assignedTech: { id: 3, name: 'Ava Original' },
    internalCategory: null,
    internalSubcategory: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, name: 'IT', isActive: true, tpSkillCustomField: 'tp_skill', tpSubskillCustomField: 'tp_subskill' });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...closedFsTicket });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({ ...closedFsTicket, ...data }));
    prismaMock.ticketAssignmentEpisode.create.mockResolvedValue({ id: 9 });
    ticketActivityRepositoryMock.create.mockResolvedValue({});
  });

  test('Closed → Pending (board reopen) nulls resolvedAt/closedAt/resolutionTimeSeconds and opens a reopen episode', async () => {
    fsClientMock.updateTicketFields.mockResolvedValue({ status: 3, updated_at: '2026-08-30T10:00:00Z' });

    await ticketService.updateFsTicket(601, 1, { status: 'Pending' }, actor);

    expect(fsClientMock.updateTicketFields).toHaveBeenCalledWith(231309, { status: 3 });
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'Pending', resolvedAt: null, closedAt: null, resolutionTimeSeconds: null }),
    }));
    expect(prismaMock.ticketAssignmentEpisode.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ ticketId: 601, technicianId: 3, workspaceId: 1, startMethod: 'unknown', startAssignedByName: 'Cora Coordinator' }),
    }));
  });

  test('reopening an UNASSIGNED ticket clears the stamps but opens no episode', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...closedFsTicket, assignedTechId: null, assignedTech: null });
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({ ...closedFsTicket, assignedTechId: null, ...data }));
    fsClientMock.updateTicketFields.mockResolvedValue({ status: 2, updated_at: '2026-08-30T10:00:00Z' });
    await ticketService.updateFsTicket(601, 1, { status: 'Open' }, actor);
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ resolvedAt: null, closedAt: null, resolutionTimeSeconds: null }),
    }));
    expect(prismaMock.ticketAssignmentEpisode.create).not.toHaveBeenCalled();
  });

  test('Resolved → Closed (terminal → terminal) keeps the stamps; Open → Resolved still stamps resolvedAt', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...closedFsTicket, status: 'Resolved', closedAt: null });
    fsClientMock.updateTicketFields.mockResolvedValue({ status: 5, updated_at: '2026-08-30T10:00:00Z' });
    await ticketService.updateFsTicket(601, 1, { status: 'Closed' }, actor);
    let { data } = prismaMock.ticket.update.mock.calls[0][0];
    expect(data.resolvedAt).toBeUndefined();
    expect(data.resolutionTimeSeconds).toBeUndefined();
    expect(prismaMock.ticketAssignmentEpisode.create).not.toHaveBeenCalled();

    jest.clearAllMocks();
    prismaMock.ticket.findFirst.mockResolvedValue({ ...closedFsTicket, status: 'Open', resolvedAt: null, closedAt: null, resolutionTimeSeconds: null });
    prismaMock.ticket.update.mockImplementation(({ data: d }) => Promise.resolve({ ...closedFsTicket, status: 'Open', ...d }));
    fsClientMock.updateTicketFields.mockResolvedValue({ status: 4, updated_at: '2026-08-30T10:00:00Z' });
    await ticketService.updateFsTicket(601, 1, { status: 'Resolved' }, actor);
    ({ data } = prismaMock.ticket.update.mock.calls[0][0]);
    expect(data.resolvedAt).toEqual(expect.any(Date));
    expect(data.closedAt).toBeUndefined();
  });

  test('FS refusing the reopen (echo keeps Closed) → nothing local, no episode', async () => {
    fsClientMock.updateTicketFields.mockResolvedValue({ status: 5, updated_at: '2026-08-30T10:00:00Z' });
    await expect(ticketService.updateFsTicket(601, 1, { status: 'Pending' }, actor))
      .rejects.toThrow(/did not accept: status \(FS kept Closed\)/);
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
    expect(prismaMock.ticketAssignmentEpisode.create).not.toHaveBeenCalled();
  });
});

describe('status transitions — regression lock (Phase MB6): no transition is forbidden', () => {
  const nativeTicket = {
    id: 501, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1042, freshserviceTicketId: null,
    subject: 'Laptop will not boot', priority: 3, createdAt: new Date('2026-08-01T10:00:00Z'), assignedTechId: null,
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' }, assignedTech: null,
  };
  const STAMPED = { resolvedAt: new Date('2026-08-02T10:00:00Z'), closedAt: new Date('2026-08-03T10:00:00Z'), resolutionTimeSeconds: 100 };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({ ...nativeTicket, ...data }));
    prismaMock.ticketAssignmentEpisode.updateMany.mockResolvedValue({ count: 0 });
    ticketActivityRepositoryMock.create.mockResolvedValue({});
    lifecycleMock.emitTicketLifecycleNotifications.mockResolvedValue({ status: 'completed' });
  });

  test('every ordered pair of the canonical 4 (incl. Closed → Pending, Closed → Open, Resolved → Open) is accepted by changeStatus', async () => {
    const STATUSES = ['Open', 'Pending', 'Resolved', 'Closed'];
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        if (from === to) continue;
        prismaMock.ticket.update.mockClear();
        const terminal = ['Resolved', 'Closed'].includes(from);
        prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, status: from, ...(terminal ? STAMPED : { resolvedAt: null, closedAt: null, resolutionTimeSeconds: null }) });
        const result = await ticketService.changeStatus(501, 1, to, actor);
        expect(result.changed).toBe(true);
        const { data } = prismaMock.ticket.update.mock.calls[0][0];
        expect(data.status).toBe(to);
        if (terminal && !['Resolved', 'Closed'].includes(to)) {
          expect(data).toMatchObject({ resolvedAt: null, closedAt: null, resolutionTimeSeconds: null });
        }
      }
    }
  });
});

// 16 Sep 2026 (Susan / Project Accounting): forwards leave on the reply lanes.
describe('ticketService.forwardTicket — two-lane delivery', () => {
  const nativeTicket = {
    id: 501, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1042, freshserviceTicketId: null,
    subject: 'Project Setup - Compañía Minera Nevada', status: 'Open', priority: 2, descriptionText: 'Set-up for Chile',
    requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' }, assignedTech: null, internalCategory: null, internalSubcategory: null,
  };
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket });
    prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9101, ...data }));
    prismaMock.mailboxConnection = { findFirst: jest.fn().mockResolvedValue(null) };
    prismaMock.ticketThreadEntry.findMany = jest.fn().mockResolvedValue([]);
    prismaMock.ticketThreadEntry.update = jest.fn().mockResolvedValue({});
    ticketThreadRepositoryMock.listForTicket.mockResolvedValue([]);
    graphMailClientMock.isConfigured.mockReturnValue(false);
    graphMailClientMock.sendMailAsMailbox.mockReset();
    sendgridMock.sendEmail.mockReset();
    sendgridMock.sendEmail.mockResolvedValue({ status: 'ok', messageId: '<sg-1@bgcengineering.ca>', provider: 'sendgrid' });
  });
  afterEach(() => {
    delete prismaMock.mailboxConnection;
    delete prismaMock.ticketThreadEntry.findMany;
    delete prismaMock.ticketThreadEntry.update;
  });

  test('an ingest-only workspace (Project Accounting) forwards via SendGrid FROM its own mailbox address', async () => {
    // pickOutboundMailbox (mode send|both) finds nothing; pickIngestMailbox finds patickets@.
    prismaMock.mailboxConnection.findFirst.mockImplementation(async ({ where }) => (
      where?.mode?.in?.includes('send') ? null : { id: 1, address: 'patickets@bgcengineering.ca', mode: 'ingest', isEnabled: true }
    ));
    const res = await ticketService.forwardTicket(501, 1, { to: ['vcontreras@bgcengineering.ca'], note: 'Would you be able to attend this set-up?' }, actor);
    expect(graphMailClientMock.sendMailAsMailbox).not.toHaveBeenCalled();
    expect(sendgridMock.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: ['vcontreras@bgcengineering.ca'],
      from: 'patickets@bgcengineering.ca',
      subject: expect.stringMatching(/^FW: .*\[TP-1042\]$/),
      context: 'ticket forward',
    }));
    expect(res.via).toBe('sendgrid');
    expect(res.from).toBe('patickets@bgcengineering.ca');
    expect(res.entry.eventType).toBe('forward');
    expect(res.entry.isPrivate).toBe(true);
  });

  test('a send-capable Graph mailbox is still preferred', async () => {
    prismaMock.mailboxConnection.findFirst.mockResolvedValue({ id: 2, address: 'it@bgcengineering.ca', mode: 'both', isEnabled: true, isPrimary: true });
    graphMailClientMock.isConfigured.mockReturnValue(true);
    graphMailClientMock.sendMailAsMailbox.mockResolvedValue({ internetMessageId: '<graph-9@bgcengineering.ca>' });
    const res = await ticketService.forwardTicket(501, 1, { to: ['someone@bgcengineering.ca'], note: null }, actor);
    expect(graphMailClientMock.sendMailAsMailbox).toHaveBeenCalledWith('it@bgcengineering.ca', expect.objectContaining({ to: ['someone@bgcengineering.ca'] }));
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
    expect(res.via).toBe('msgraph');
    expect(res.entry.emailMessageId).toBe('<graph-9@bgcengineering.ca>');
  });

  test('when neither lane can deliver, the error says what to fix instead of a mailbox-mode riddle', async () => {
    sendgridMock.sendEmail.mockRejectedValue(new Error('SendGrid not configured'));
    await expect(ticketService.forwardTicket(501, 1, { to: ['x@bgcengineering.ca'] }, actor))
      .rejects.toThrow(/could not be sent .* Ticket Mailboxes .* SendGrid/);
  });

  test('still refuses without a valid destination', async () => {
    await expect(ticketService.forwardTicket(501, 1, { to: ['not-an-email'] }, actor)).rejects.toThrow(/valid destination/);
  });

  // QA 11-16 #1b: links in the note and in the forwarded messages survived as bare words.
  test('the note\'s link and the thread\'s links reach the e-mail; the stored entry keeps the note\'s link', async () => {
    ticketThreadRepositoryMock.listForTicket.mockResolvedValue([{
      id: 77, eventType: 'reply', isPrivate: false, actorName: 'Ada Agent', occurredAt: '2026-11-16T15:43:08Z',
      bodyText: 'the form', bodyHtml: '<a href="https://forms.example.com/play?id=2824&amp;x=1">the form</a><script>alert(1)</script>',
    }]);
    const res = await ticketService.forwardTicket(501, 1, {
      to: ['ops@example.com'],
      note: 'Please use this link',
      noteHtml: '<p>Please use <a href="https://docs.example.com/guide">this link</a></p><img src=x onerror="alert(1)">',
    }, actor);
    const mail = sendgridMock.sendEmail.mock.calls[0][0];
    expect(mail.html).toContain('<a href="https://docs.example.com/guide">this link</a>');
    expect(mail.html).toContain('<a href="https://forms.example.com/play?id=2824&amp;x=1">the form</a>');
    expect(mail.html).not.toMatch(/<script|onerror/);
    const stored = prismaMock.ticketThreadEntry.create.mock.calls[0][0].data;
    expect(stored.eventType).toBe('forward');
    expect(stored.isPrivate).toBe(true);
    expect(stored.bodyHtml).toBe('<p>Forwarded to ops@example.com</p><p>Please use <a href="https://docs.example.com/guide">this link</a></p><img src="x" />');
    expect(stored.bodyText).toBe('Forwarded to ops@example.com — Please use this link');
    expect(stored.rawPayload).toEqual({ forwardTo: ['ops@example.com'] });
    expect(res.entry.bodyHtml).toContain('this link');
  });

  test('a picture pasted into the forward note as data: becomes an attachment, never inline (review)', async () => {
    attachmentServiceMock.upload.mockClear();
    await ticketService.forwardTicket(501, 1, {
      to: ['ops@example.com'],
      note: 'See screen',
      noteHtml: '<p>See screen</p><img src="data:image/png;base64,iVBORw0KGgo=">',
    }, actor);
    const mail = sendgridMock.sendEmail.mock.calls[0][0];
    expect(mail.html).not.toContain('data:image');
    expect(mail.html).toContain('[Pasted image attached: pasted-image-1.png]');
    expect(attachmentServiceMock.upload.mock.calls.map((c) => c[0].fileName)).toContain('pasted-image-1.png');
  });

  test('a forward note over the text limit is refused before anything is sent', async () => {
    await expect(ticketService.forwardTicket(501, 1, { to: ['ops@example.com'], noteHtml: `<p>${'x'.repeat(400001)}</p>` }, actor))
      .rejects.toThrow(/too long to send/);
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
  });

  test('a plain-text note (the team forward) still forwards as before', async () => {
    await ticketService.forwardTicket(501, 1, { to: ['ops@example.com'], note: 'a < b & c' }, actor);
    expect(sendgridMock.sendEmail.mock.calls[0][0].html).toContain('<p>a &lt; b &amp; c</p><hr/>');
    expect(prismaMock.ticketThreadEntry.create.mock.calls[0][0].data.bodyHtml).toBeNull();
  });

  // QA 11-16 #2: Forward takes attachments.
  test('files ride the forward e-mail and are stored on the forward\'s entry', async () => {
    const small = { originalname: 'quote.pdf', mimetype: 'application/pdf', size: 4, buffer: Buffer.from('%PDF') };
    const big = { originalname: 'video.mp4', mimetype: 'video/mp4', size: 4 * 1024 * 1024, buffer: Buffer.alloc(4 * 1024 * 1024) };
    attachmentServiceMock.upload.mockClear();
    const res = await ticketService.forwardTicket(501, 1, { to: ['ops@example.com'], note: '' }, actor, [small, big]);
    const mail = sendgridMock.sendEmail.mock.calls[0][0];
    // ≤3 MB files are mailed (same rule as a reply); every file is stored.
    expect(mail.attachments.map((a) => a.name)).toEqual(['quote.pdf']);
    expect(mail.attachments[0].contentBytes).toBe(Buffer.from('%PDF').toString('base64'));
    expect(attachmentServiceMock.upload.mock.calls.map(([a]) => [a.fileName, a.threadEntryId])).toEqual([['quote.pdf', 9101], ['video.mp4', 9101]]);
    expect(res.attachments).toHaveLength(2);
    expect(res.attachmentsFailed).toBeUndefined();
    // Stored before the mirror job, so the FreshService copy carries them.
    expect(mirrorServiceMock.enqueueThreadEntry).toHaveBeenCalledWith(1, 501, 9101);
  });

  test('a file that cannot be stored is reported back, the forward still stands', async () => {
    attachmentServiceMock.upload.mockRejectedValueOnce(new Error('blob down'));
    const file = { originalname: 'a.png', mimetype: 'image/png', size: 1, buffer: Buffer.from('a') };
    const res = await ticketService.forwardTicket(501, 1, { to: ['ops@example.com'] }, actor, [file]);
    expect(res.attachmentsFailed).toEqual([{ fileName: 'a.png', reason: 'blob down' }]);
    expect(res.entry.eventType).toBe('forward');
  });

  test('a ticket with no room for the files refuses before anything is sent', async () => {
    prismaMock.ticketAttachment = { count: jest.fn().mockResolvedValue(19) };
    try {
      const files = ['a.png', 'b.png'].map((n) => ({ originalname: n, mimetype: 'image/png', size: 1, buffer: Buffer.from('x') }));
      await expect(ticketService.forwardTicket(501, 1, { to: ['ops@example.com'] }, actor, files))
        .rejects.toThrow(/holds 19 files and can keep 20, so this message can add 1 more, not 2/);
      expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
      expect(prismaMock.ticketThreadEntry.create).not.toHaveBeenCalled();
    } finally {
      delete prismaMock.ticketAttachment;
    }
  });
});

describe('forwardBlockHtml (QA 11-16)', () => {
  test('keeps links, strips script, falls back to escaped text, never cuts inside a tag', () => {
    expect(forwardBlockHtml('<p>See <a href="https://x.example.com">here</a></p><script>x()</script>', 'See here'))
      .toBe('<p>See <a href="https://x.example.com">here</a></p>');
    expect(forwardBlockHtml(null, 'a <b>\nnext')).toBe('a &lt;b&gt;<br/>next');
    expect(forwardBlockHtml('', '')).toBe('');
    const cut = forwardBlockHtml(`<p>${'x'.repeat(30)}</p><a href="https://example.com/long">link</a>`, '', 40);
    expect(cut).toBe(`<p>${'x'.repeat(30)}</p><p>[…]</p>`);
  });
});

describe('note / reply files (QA 11-16 #3)', () => {
  const ticket = {
    id: 601, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1050, freshserviceTicketId: null,
    subject: 'Screens', status: 'Open', requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
  };
  const shots = (n) => Array.from({ length: n }, (_, i) => ({ originalname: `pasted-image-${i + 1}.png`, mimetype: 'image/png', size: 10, buffer: Buffer.from(`img${i}`) }));
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.ticket.findFirst.mockResolvedValue({ ...ticket });
    prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9201, ...data }));
    prismaMock.ticketThreadEntry.findMany = jest.fn().mockResolvedValue([]);
  });
  afterEach(() => {
    delete prismaMock.ticketThreadEntry.findMany;
    delete prismaMock.ticketAttachment;
  });

  test('twelve pasted screenshots on a note are all stored on the note', async () => {
    const res = await ticketService.addPrivateNote(601, 1, { bodyText: 'Screens below' }, actor, shots(12));
    expect(attachmentServiceMock.upload).toHaveBeenCalledTimes(12);
    expect(attachmentServiceMock.upload.mock.calls.every(([a]) => a.threadEntryId === 9201)).toBe(true);
    expect(res.attachments).toHaveLength(12);
    expect(res.attachmentsFailed).toBeUndefined();
  });

  test('a file that fails to store is named in the response instead of only logged', async () => {
    attachmentServiceMock.upload
      .mockResolvedValueOnce({ id: 1, fileName: 'pasted-image-1.png' })
      .mockRejectedValueOnce(new Error('A ticket can hold at most 20 attachments'));
    const res = await ticketService.addPrivateNote(601, 1, { bodyText: 'Two screens' }, actor, shots(2));
    expect(res.attachments).toHaveLength(1);
    expect(res.attachmentsFailed).toEqual([{ fileName: 'pasted-image-2.png', reason: 'A ticket can hold at most 20 attachments' }]);
  });

  test('a ticket already at its file limit refuses the note before it is saved', async () => {
    prismaMock.ticketAttachment = { count: jest.fn().mockResolvedValue(20) };
    await expect(ticketService.addPrivateNote(601, 1, { bodyText: 'More screens' }, actor, shots(3)))
      .rejects.toThrow(/already holds 20 files/);
    expect(prismaMock.ticketThreadEntry.create).not.toHaveBeenCalled();
  });
});

describe('describeOversizeBody — what a "too long to send" body is made of (25 Sep 2026)', () => {
  test('counts embedded pictures by type, VML images, style blocks and base64 runs', () => {
    const b64 = 'A'.repeat(5000);
    const html = `<style>p{margin:0}</style><p>Hi</p><img src="data:image/png;base64,${b64}"><img src='data:image/svg+xml;base64,${b64}'>`
      + '<v:imagedata src="x"></v:imagedata><img src="cid:image001.png">';
    const d = describeOversizeBody(html);
    expect(d.length).toBe(html.length);
    expect(d.imgTags).toBe(3);
    expect(d.dataUris).toEqual({ 'image/png': 1, 'image/svg+xml': 1 });
    expect(d.vmlImages).toBe(1);
    expect(d.styleBytes).toBe('<style>p{margin:0}</style>'.length);
    expect(d.base64Runs).toBe(2);
    expect(d.longestBase64Run).toBeGreaterThanOrEqual(5000);
  });

  test('an ordinary body describes as small and harmless', () => {
    expect(describeOversizeBody('<p>Thanks, done.</p>')).toMatchObject({ imgTags: 0, dataUris: {}, base64Runs: 0 });
    expect(describeOversizeBody(null).length).toBe(0);
  });
});

describe('Re-opened state + filter + sort (QA 09-25 #1)', () => {
  const reopenedAt = new Date('2026-09-20T10:00:00Z');
  const before = new Date('2026-09-19T10:00:00Z');
  const after = new Date('2026-09-21T10:00:00Z');
  const future = new Date(Date.now() + 3600 * 1000);
  const tp = (over = {}) => ({
    origin: 'ticketpulse', status: 'Open', assignedTechId: 7, firstPublicAgentReplyAt: null,
    frDueBy: null, activitiesSyncedAt: null, activitiesSyncError: null, reopenedAt, reopenCount: 1, ...over,
  });

  test.each([
    ['stuck reopen, no reply since → reopened', tp(), false, {}, 'reopened'],
    ['requester reply beats reopened', tp(), true, {}, 'requester_responded'],
    ['reopened beats response_due', tp({ frDueBy: future }), false, {}, 'reopened'],
    ['reopened beats new', tp({ assignedTechId: null }), false, {}, 'reopened'],
    ['agent replied before the reopen → still reopened', tp(), false, { lastAgentReplyAt: before }, 'reopened'],
    ['agent replied after the reopen → no longer reopened', tp(), false, { lastAgentReplyAt: after }, null],
    ['first reply after the reopen counts too', tp({ firstPublicAgentReplyAt: after }), false, {}, null],
    ['Pending-base reopened ticket still shows', tp({ status: 'Pending' }), false, {}, 'reopened'],
    ['terminal again → null', tp({ status: 'Closed' }), false, {}, null],
    ['never reopened → falls through to the old rules', tp({ reopenedAt: null, reopenCount: 0, assignedTechId: null }), false, {}, 'new'],
    ['FS-born with unknowable history still shows reopened', tp({ origin: 'freshservice' }), false, {}, 'reopened'],
  ])('%s', (_label, ticket, awaiting, opts, expected) => {
    expect(deriveQueueState(ticket, awaiting, null, opts)).toBe(expected);
  });

  test('?reopened=1 → reopenedAt not null, scoped to Open/Pending bases unless statuses were picked', async () => {
    const where = await ticketService.buildListWhere(1, { reopened: '1' });
    expect(where.reopenedAt).toEqual({ not: null });
    // Registry-resolved (custom Open/Pending-base names ride along); never terminal.
    expect(where.status.in).toEqual(expect.arrayContaining(['Open', 'Pending']));
    expect(where.status.in).not.toEqual(expect.arrayContaining(['Closed']));
    expect(where.status.in).not.toEqual(expect.arrayContaining(['Resolved']));
    const picked = await ticketService.buildListWhere(1, { reopened: 'true', status: 'Closed' });
    expect(picked.status).toEqual({ in: ['Closed'] });
    expect(picked.reopenedAt).toEqual({ not: null });
    expect((await ticketService.buildListWhere(1, { reopened: '0' })).reopenedAt).toBeUndefined();
  });

  describe('view = only tickets still waiting after the reopen (QA 09-28 #3)', () => {
    // A tiny in-memory stand-in for the two tables, evaluated with the same
    // rules the SQL spells out, so the fixtures read like the QA report.
    const rows = {
      tickets: [
        { id: 11, status: 'Open', reopened_at: reopenedAt, first_public_agent_reply_at: null }, // no reply since
        { id: 12, status: 'Open', reopened_at: reopenedAt, first_public_agent_reply_at: null }, // agent replied after
        { id: 13, status: 'Pending', reopened_at: reopenedAt, first_public_agent_reply_at: null }, // agent replied BEFORE the reopen
        { id: 14, status: 'Open', reopened_at: reopenedAt, first_public_agent_reply_at: null }, // only a private note after
        { id: 15, status: 'Open', reopened_at: reopenedAt, first_public_agent_reply_at: after }, // first reply stamped after
      ],
      entries: [
        { ticket_id: 12, occurred_at: after, is_private: false, incoming: false, author_type: 'agent', body_text: 'On it' },
        { ticket_id: 13, occurred_at: before, is_private: false, incoming: false, author_type: 'agent', body_text: 'Done' },
        { ticket_id: 14, occurred_at: after, is_private: true, incoming: false, author_type: 'agent', body_text: 'note' },
        { ticket_id: 11, occurred_at: after, is_private: false, incoming: true, author_type: 'requester', body_text: 'still broken' },
      ],
    };
    const evaluate = () => rows.tickets.filter((t) => t.reopened_at
      && (!t.first_public_agent_reply_at || t.first_public_agent_reply_at <= t.reopened_at)
      && !rows.entries.some((e) => e.ticket_id === t.id && e.occurred_at > t.reopened_at
        && e.is_private !== true && e.body_text !== null && e.body_text !== undefined && e.incoming !== true && e.author_type !== 'requester'))
      .map((t) => ({ id: t.id }));

    test('reopened with no agent reply since → in the view; agent reply after the reopen → out', async () => {
      prismaMock.$queryRaw.mockReset();
      prismaMock.$queryRaw.mockImplementation(async () => evaluate());
      const where = await ticketService.buildListWhere(1, { reopened: '1' });
      const idClause = where.AND.find((c) => c.id);
      expect(idClause.id.in.sort()).toEqual([11, 13, 14]);
      expect(idClause.id.in).not.toContain(12);
      expect(idClause.id.in).not.toContain(15);
      // The SQL carries the same rule: NOT EXISTS a public, outgoing entry after reopened_at.
      const sql = prismaMock.$queryRaw.mock.calls[0][0].join('?');
      expect(sql).toMatch(/NOT EXISTS/);
      expect(sql).toMatch(/te\.occurred_at > t\.reopened_at/);
      expect(sql).toMatch(/te\.incoming IS DISTINCT FROM true/);
      expect(sql).toMatch(/first_public_agent_reply_at <= t\.reopened_at/);
      expect(where.reopenedAt).toEqual({ not: null });
    });

    test('the list total (count pill) uses the same where as the rows', async () => {
      prismaMock.$queryRaw.mockReset();
      prismaMock.$queryRaw.mockImplementation(async (strings) => (strings.join('?').includes('reopened_at IS NOT NULL') ? evaluate() : []));
      prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, internalDomains: [] });
      prismaMock.ticket.count.mockResolvedValue(3);
      prismaMock.ticket.findMany.mockResolvedValue([]);
      await ticketService.listTickets(1, { reopened: '1' });
      const countWhere = prismaMock.ticket.count.mock.calls.at(-1)[0].where;
      const rowsWhere = prismaMock.ticket.findMany.mock.calls.at(-1)[0].where;
      expect(countWhere).toEqual(rowsWhere);
      expect(countWhere.AND.find((c) => c.id).id.in.sort()).toEqual([11, 13, 14]);
    });

    test('a failed lookup keeps the plain reopenedAt filter instead of an empty view', async () => {
      prismaMock.$queryRaw.mockReset();
      prismaMock.$queryRaw.mockRejectedValue(new Error('boom'));
      const where = await ticketService.buildListWhere(1, { reopened: '1' });
      expect(where.reopenedAt).toEqual({ not: null });
      expect((where.AND || []).find((c) => c.id)).toBeUndefined();
      prismaMock.$queryRaw.mockReset();
      prismaMock.$queryRaw.mockResolvedValue([]);
    });
  });

  test('sort=reopenedAt orders by the latest stuck reopen, never-reopened last', async () => {
    jest.clearAllMocks();
    prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, internalDomains: [] });
    prismaMock.ticket.count.mockResolvedValue(0);
    prismaMock.ticket.findMany.mockResolvedValue([]);
    prismaMock.$queryRaw.mockResolvedValue([]);
    await ticketService.listTickets(1, { sort: 'reopenedAt', dir: 'desc' });
    expect(prismaMock.ticket.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ reopenedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    }));
  });

  test('list rows: an outgoing last entry after the reopen clears the state (same single query)', async () => {
    jest.clearAllMocks();
    prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, internalDomains: [] });
    prismaMock.ticket.count.mockResolvedValue(2);
    prismaMock.ticket.findMany.mockResolvedValue([
      { ...tp(), id: 1, requester: null, tagLinks: [] },
      { ...tp(), id: 2, requester: null, tagLinks: [] },
    ]);
    prismaMock.$queryRaw.mockResolvedValue([
      { ticket_id: 1, incoming: false, author_type: 'agent', occurred_at: after },
      { ticket_id: 2, incoming: false, author_type: 'agent', occurred_at: before },
    ]);
    prismaMock.assignmentPipelineRun.findMany = jest.fn().mockResolvedValue([]);
    prismaMock.ticketProposedReply = { findMany: jest.fn().mockResolvedValue([]) };
    prismaMock.ticketAssignmentEpisode.findMany = jest.fn().mockResolvedValue([]);
    const { items } = await ticketService.listTickets(1, {});
    expect(items.map((t) => t.state)).toEqual([null, 'reopened']);
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
  });
});

describe('extractInlineImages — pasted pictures leave the body (30 Sep 2026)', () => {
  const b64 = Buffer.from('fake-image-bytes').toString('base64');

  test('each embedded picture becomes a file and a marker; everything else is untouched', () => {
    const { html, files } = extractInlineImages(`<p>a</p><img src="data:image/jpeg;base64,${b64}" width="40"><p>b</p><img src="https://x.io/logo.png">`);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ originalname: 'pasted-image-1.jpg', mimetype: 'image/jpeg', size: 16 });
    expect(files[0].buffer.toString()).toBe('fake-image-bytes');
    expect(html).toBe('<p>a</p><p><em>[Pasted image attached: pasted-image-1.jpg]</em></p><p>b</p><img src="https://x.io/logo.png">');
  });

  test('base64 wrapped across lines still decodes; no pictures → the same string back', () => {
    const wrapped = `${b64.slice(0, 8)}\n  ${b64.slice(8)}`;
    expect(extractInlineImages(`<img src="data:image/png;base64,${wrapped}">`).files[0].buffer.toString()).toBe('fake-image-bytes');
    const plain = '<p>no pictures</p>';
    expect(extractInlineImages(plain)).toEqual({ html: plain, files: [] });
    expect(extractInlineImages(null)).toEqual({ html: null, files: [] });
  });

  test('the text limit is 400 000 characters', () => {
    expect(MAX_BODY_CHARS).toBe(400000);
  });
});
