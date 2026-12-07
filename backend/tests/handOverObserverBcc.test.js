import { jest } from '@jest/globals';

/**
 * Hand-over forwards Bcc the workspace's workflow mail observers (Dec 2026).
 * A hand-over is not a workflow e-mail, so the send-time observer rule never
 * saw it. Now a HAND-OVER (never a plain forward) Bccs every active observer
 * who watches all workflows: not ended ones, not scoped ones, never anyone on
 * To, never the partner team's own addresses. Both send lanes carry the Bcc,
 * and the hand-over entry records it. Invented names and example.com only.
 */

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  ticket: { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  ticketThreadEntry: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  ticketAttachment: { findMany: jest.fn(), count: jest.fn() },
  teamForward: { findFirst: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn(), update: jest.fn(), create: jest.fn() },
  notificationDelivery: { create: jest.fn() },
  notificationWorkflow: { count: jest.fn() },
  notificationWorkflowRun: { findMany: jest.fn(), updateMany: jest.fn() },
  mailboxConnection: { findFirst: jest.fn(), findMany: jest.fn() },
  mailboxAlias: { findMany: jest.fn() },
  userEmailSignature: { findUnique: jest.fn() },
  ticketActivity: { create: jest.fn(), findMany: jest.fn() },
  appSettings: { findUnique: jest.fn() },
  emailHealthEvent: { create: jest.fn() },
  ticketStatusDefinition: {
    findMany: jest.fn().mockResolvedValue([
      { id: 1, workspaceId: 1, name: 'Open', baseStatus: 'Open', sortOrder: 0, isSystem: true, isActive: true },
      { id: 2, workspaceId: 1, name: 'Pending', baseStatus: 'Pending', sortOrder: 1, isSystem: true, isActive: true },
      { id: 3, workspaceId: 1, name: 'Resolved', baseStatus: 'Resolved', sortOrder: 2, isSystem: true, isActive: true },
      { id: 4, workspaceId: 1, name: 'Closed', baseStatus: 'Closed', sortOrder: 3, isSystem: true, isActive: true },
    ]),
  },
  $queryRaw: jest.fn(),
  $transaction: jest.fn(),
};
const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
const ticketThreadRepositoryMock = { listForTicket: jest.fn() };
const lifecycleMock = { emitTicketLifecycleNotifications: jest.fn(), emitTicketEvent: jest.fn().mockResolvedValue({ status: 'completed' }) };
const activityMock = { create: jest.fn().mockResolvedValue({ id: 1 }) };
const sendgridMock = { sendEmail: jest.fn() };
const graphMailClientMock = { isConfigured: jest.fn(() => false), sendMailAsMailbox: jest.fn() };
const emailHealthMock = { recordSuccess: jest.fn(), recordFailure: jest.fn() };
const mirrorServiceMock = {
  enqueueThreadEntry: jest.fn().mockResolvedValue({ id: 3 }),
  enqueueFieldSync: jest.fn(),
  getClient: jest.fn(),
  getInteractiveClient: jest.fn(async () => ({ addNote: jest.fn() })),
};
const attachmentServiceMock = {
  isConfigured: jest.fn(() => true),
  validateUpload: jest.fn(),
  upload: jest.fn(),
  bufferFor: jest.fn(),
  maxAttachmentsPerTicket: 100,
};
const rollUpMock = { assertNoOpenChildren: jest.fn(), afterChildStatusChange: jest.fn(), recomputeReadiness: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: loggerMock }));
jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({ default: { evaluate: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityMock }));
jest.unstable_mockModule('../src/services/ticketThreadRepository.js', () => ({ default: ticketThreadRepositoryMock }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ default: lifecycleMock }));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: { findByEmail: jest.fn(), createNative: jest.fn() } }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({ default: sendgridMock }));
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({ default: graphMailClientMock }));
jest.unstable_mockModule('../src/services/emailHealthService.js', () => ({ default: emailHealthMock }));
jest.unstable_mockModule('../src/services/mailboxAliasService.js', () => ({ getMailboxAliases: jest.fn(async () => []) }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/services/assignmentPipelineService.js', () => ({ default: { runPipeline: jest.fn() } }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: { getUserProfile: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: mirrorServiceMock }));
jest.unstable_mockModule('../src/services/ticketRollUpService.js', () => ({ default: rollUpMock }));
jest.unstable_mockModule('../src/services/attachmentService.js', () => ({
  default: attachmentServiceMock,
  MAX_ATTACHMENT_BYTES: 100 * 1024 * 1024,
  MAX_ATTACHMENTS_PER_TICKET: 100,
}));
jest.unstable_mockModule('../src/services/originalRecipientsService.js', () => ({
  ownMailboxAddresses: jest.fn(async () => ['it@example.com']),
  isOwnAddress: (address, own) => (own || []).includes(String(address || '').toLowerCase()),
  bareAddress: (v) => String(v || '').trim().toLowerCase(),
}));

const { default: ticketService } = await import('../src/services/ticketService.js');
const { default: teamForwardService } = await import('../src/services/teamForwardService.js');
const { clearMailSubjectCache } = await import('../src/services/mailSubjectService.js');
const { handoverObserverBcc, invalidateObserverCache, observerSettingKey } = await import('../src/services/workflowMailObserverService.js');

const actor = { email: 'ada@example.com', name: 'Ada Agent', role: 'viewer', workspaceRole: 'viewer', technicianId: 7, kind: 'member' };
const TEAM = {
  id: 3, label: 'Example Solutions Team', email: 'solutions@example.com', enabled: true,
  handoverEnabled: true, showInAssignee: true, notifyRequester: true, updatedAt: new Date(), memberEmails: ['mo.member@example.com'],
};
const TICKET = {
  id: 501, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1042, freshserviceTicketId: null, mirrorState: 'mirrored',
  subject: 'Power app form fails', status: 'Open', priority: 2,
  description: '<p>The form errors on submit.</p>', descriptionText: 'The form errors on submit.',
  createdAt: new Date('2026-11-27T17:14:00Z'),
  toEmails: ['it@example.com'], ccEmails: [], replyCcEmails: [],
  requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
  assignedTechId: 7, assignedTech: { id: 7, name: 'Ada Agent' },
  internalCategory: null, internalSubcategory: null, handedOverTo: null,
};
const FUTURE = '2099-01-01T00:00:00.000Z';
const PAST = '2020-01-01T00:00:00.000Z';
const observer = (email, over = {}) => ({ email, name: null, until: FUTURE, workflowIds: null, addedBy: 'admin@example.com', addedAt: PAST, ...over });

let current;
let observers;
let observerReadFails;

beforeEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  teamForwardService.resetPartnerCache();
  invalidateObserverCache();
  clearMailSubjectCache?.();
  current = { ...TICKET };
  observers = [];
  observerReadFails = false;
  prismaMock.ticket.findFirst.mockImplementation(async () => ({ ...current }));
  prismaMock.ticket.update.mockImplementation(async ({ data }) => { current = { ...current, ...data }; return { ...current }; });
  prismaMock.teamForward.findFirst.mockResolvedValue({ ...TEAM });
  prismaMock.teamForward.findMany.mockResolvedValue([{ ...TEAM }]);
  prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9101, ...data }));
  prismaMock.ticketThreadEntry.update.mockResolvedValue({});
  prismaMock.ticketThreadEntry.findMany.mockResolvedValue([]);
  prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(null);
  prismaMock.ticketAttachment.findMany.mockResolvedValue([]);
  prismaMock.ticketAttachment.count.mockResolvedValue(0);
  prismaMock.mailboxConnection.findFirst.mockResolvedValue(null);
  prismaMock.mailboxConnection.findMany.mockResolvedValue([]);
  prismaMock.mailboxAlias.findMany.mockResolvedValue([]);
  prismaMock.userEmailSignature.findUnique.mockResolvedValue(null);
  prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, name: 'IT' });
  prismaMock.appSettings.findUnique.mockImplementation(async ({ where }) => {
    if (where?.key !== observerSettingKey(1)) return null;
    if (observerReadFails) throw new Error('database unavailable');
    return { key: where.key, value: JSON.stringify({ observers }) };
  });
  prismaMock.$queryRaw.mockResolvedValue([]);
  ticketThreadRepositoryMock.listForTicket.mockResolvedValue([]);
  graphMailClientMock.isConfigured.mockReturnValue(false);
  graphMailClientMock.sendMailAsMailbox.mockResolvedValue({ internetMessageId: '<g-1@example.com>' });
  sendgridMock.sendEmail.mockResolvedValue({ status: 'ok', messageId: '<sg-1@example.com>', provider: 'sendgrid' });
  attachmentServiceMock.isConfigured.mockReturnValue(true);
  rollUpMock.assertNoOpenChildren.mockResolvedValue(undefined);
  lifecycleMock.emitTicketEvent.mockResolvedValue({ status: 'completed' });
  prismaMock.notificationWorkflow.count.mockResolvedValue(1);
  prismaMock.notificationWorkflowRun.findMany.mockResolvedValue([]);
  prismaMock.notificationWorkflowRun.updateMany.mockResolvedValue({ count: 1 });
});

const spyClose = () => {
  jest.spyOn(ticketService, 'assignTicket').mockImplementation(async () => { current = { ...current, assignedTechId: null, assignedTech: null }; return { changed: true }; });
  jest.spyOn(ticketService, 'changeStatus').mockImplementation(async (_id, _ws, status) => { current = { ...current, status }; return { changed: true }; });
  jest.spyOn(ticketService, 'updateFsTicket').mockImplementation(async () => ({ synced: ['status'] }));
};
const handOver = async () => {
  spyClose();
  return ticketService.handOverTicket(501, 1, { teamForwardId: 3, note: 'Please take this one' }, actor);
};
const sgMail = () => sendgridMock.sendEmail.mock.calls[0][0];
const entryOf = (type) => prismaMock.ticketThreadEntry.create.mock.calls.find(([{ data }]) => data.eventType === type)?.[0].data;

describe('hand-over forward: observers who watch every workflow are Bcc\'d', () => {
  test('an active all-workflows observer is Bcc\'d (SendGrid lane) and the entry records it', async () => {
    observers = [observer('olive.observer@example.com')];
    await handOver();
    const mail = sgMail();
    expect(mail.to).toEqual(['solutions@example.com']);
    expect(mail.bcc).toEqual(['olive.observer@example.com']);
    expect(mail.cc || []).toEqual([]);
    expect(entryOf('handover').rawPayload).toMatchObject({ to: ['solutions@example.com'], bcc: ['olive.observer@example.com'] });
  });

  test('the Graph lane carries the Bcc as Bcc', async () => {
    observers = [observer('olive.observer@example.com')];
    graphMailClientMock.isConfigured.mockReturnValue(true);
    prismaMock.mailboxConnection.findFirst.mockResolvedValue({ id: 5, workspaceId: 1, address: 'it@example.com', mode: 'both', isEnabled: true });
    await handOver();
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
    const [from, mail] = graphMailClientMock.sendMailAsMailbox.mock.calls[0];
    expect(from).toBe('it@example.com');
    expect(mail.to).toEqual(['solutions@example.com']);
    expect(mail.bcc).toEqual(['olive.observer@example.com']);
    expect(mail.cc).toEqual([]);
  });

  test('ended and scoped observers are left out; repeats are sent once', async () => {
    observers = [
      observer('olive.observer@example.com'),
      observer('ended.observer@example.com', { until: PAST }),
      observer('scoped.observer@example.com', { workflowIds: [12] }),
      observer('Olive.Observer@Example.com'),
    ];
    await handOver();
    expect(sgMail().bcc).toEqual(['olive.observer@example.com']);
    expect(entryOf('handover').rawPayload.bcc).toEqual(['olive.observer@example.com']);
  });

  test('never the partner team\'s own addresses (shared address or a member)', async () => {
    observers = [observer('solutions@example.com'), observer('mo.member@example.com')];
    await handOver();
    const mail = sgMail();
    expect(mail.to).toEqual(['solutions@example.com']);
    expect(mail.bcc || []).toEqual([]);
    expect(entryOf('handover').rawPayload).not.toHaveProperty('bcc');
  });

  test('no observers: the forward is unchanged', async () => {
    await handOver();
    expect(sgMail().bcc || []).toEqual([]);
    expect(entryOf('handover').rawPayload).not.toHaveProperty('bcc');
  });

  test('a failed observer read: the forward still goes, without Bcc, and says so in the log', async () => {
    observers = [observer('olive.observer@example.com')];
    observerReadFails = true;
    const res = await handOver();
    expect(sendgridMock.sendEmail).toHaveBeenCalledTimes(1);
    expect(sgMail().bcc || []).toEqual([]);
    expect(res).toBeTruthy();
    expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringMatching(/observers: read failed for workspace 1/i));
  });
});

describe('plain forward: no observer Bcc', () => {
  test('a plain forward never Bccs observers', async () => {
    observers = [observer('olive.observer@example.com')];
    await ticketService.forwardTicket(501, 1, { to: ['someone@example.com'], note: 'FYI' }, actor);
    const mail = sgMail();
    expect(mail.to).toEqual(['someone@example.com']);
    expect(mail.bcc || []).toEqual([]);
    expect(entryOf('forward').rawPayload).not.toHaveProperty('bcc');
  });
});

describe('dedupe against To', () => {
  test('an observer already on To is not Bcc\'d as well', async () => {
    observers = [observer('olive.observer@example.com'), observer('otto.observer@example.com')];
    await ticketService.forwardTicket(501, 1, { to: ['Olive.Observer@example.com'], note: '' }, actor, [], {
      handover: { teamForwardId: 3, teamLabel: 'Example Solutions Team', requesterNotified: false, requesterNotice: 'off_for_team', leftOut: [], partnerAddresses: [] },
    });
    const mail = sgMail();
    expect(mail.to).toEqual(['olive.observer@example.com']);
    expect(mail.bcc).toEqual(['otto.observer@example.com']);
  });

  test('handoverObserverBcc: To, Cc and excluded addresses never come back, in any case or "Name <address>" shape', async () => {
    observers = [observer('a.one@example.com'), observer('b.two@example.com'), observer('c.three@example.com'), observer('d.four@example.com')];
    const out = await handoverObserverBcc({
      workspaceId: 1, to: ['A.One@example.com'], cc: ['Bea Two <b.two@example.com>'], exclude: ['C.THREE@example.com'],
    });
    expect(out).toEqual(['d.four@example.com']);
  });
});
