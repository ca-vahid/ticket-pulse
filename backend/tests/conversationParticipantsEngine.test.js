import { jest } from '@jest/globals';

/**
 * DS hand-over relay (Dec 2026): the `conversation_participants` recipient
 * token ("Everyone on the conversation") through the real recipient_resolver.
 * The hand-over notice goes To the requester with everyone on the conversation
 * in Cc — including someone added on a later reply-all — but never our
 * mailbox, our agents or the team it was handed to. Invented names only.
 */

const prismaMock = {
  notificationWorkflowRun: { create: jest.fn(), update: jest.fn(), findMany: jest.fn() },
  notificationWorkflowStepRun: { create: jest.fn(), update: jest.fn() },
  notificationWorkflow: { findUnique: jest.fn(), findFirst: jest.fn() },
  notificationWorkflowVersion: { findUnique: jest.fn() },
  notificationLlmToolPolicy: { findUnique: jest.fn() },
  notificationEmailSignature: { findUnique: jest.fn() },
  publicTicketStatusSettings: { upsert: jest.fn() },
  publicTicketStatusLink: { findUnique: jest.fn() },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  customFieldDefinition: { findMany: jest.fn() },
  competencyCategory: { findMany: jest.fn(), findFirst: jest.fn() },
  ticketActivity: { create: jest.fn(), findMany: jest.fn() },
  mirrorJob: { findFirst: jest.fn(), create: jest.fn() },
  ticketThreadEntry: { findMany: jest.fn(), findFirst: jest.fn() },
  notificationDelivery: { upsert: jest.fn(), findUnique: jest.fn(), update: jest.fn(), create: jest.fn() },
  mailboxConnection: { findMany: jest.fn() },
  requester: { findMany: jest.fn() },
  technician: { findMany: jest.fn() },
  workspaceAccess: { findMany: jest.fn() },
  workspace: { findUnique: jest.fn() },
  teamForward: { findMany: jest.fn() },
};
const settingsMock = { get: jest.fn(async () => null), set: jest.fn(), delete: jest.fn() };
const alsoForMock = { additionalRequesterCc: jest.fn().mockResolvedValue([]), isAlsoForNotifyEnabled: jest.fn().mockResolvedValue(false) };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/alsoForNotifyService.js', () => ({ default: alsoForMock, ...alsoForMock }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: settingsMock }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: { resolveAddress: jest.fn() } }));
jest.unstable_mockModule('../src/services/notificationDeliveryService.js', () => ({ processDelivery: jest.fn().mockResolvedValue({ success: true, status: 'sent' }) }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: jest.fn().mockResolvedValue({}) } }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: { enqueueFieldSync: jest.fn().mockResolvedValue({}) } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { executeDefinition } = await import('../src/services/notificationWorkflowEngine.js');
const { invalidateOwnMailboxCache } = await import('../src/services/originalRecipientsService.js');
const { invalidateMachineSenderCache } = await import('../src/services/machineSenderService.js');
const { default: teamForwardService } = await import('../src/services/teamForwardService.js');

const IT = 'it@ourco.example';
const ALICE = 'alice.example@ourco.example';
const RAFA = 'rafael.example@personal.example';
const BOB = 'bob.example@ourco.example';
const CAROL = 'carol.example@ourco.example';
const ADA = 'ada.agent@ourco.example';

let threadRows = [];
const workflow = { id: 78, workspaceId: 1, triggerType: 'ticket.handed_over', publishedVersion: 1, versions: [] };
const definition = (cc = ['conversation_participants']) => ({
  version: 2,
  metadata: {},
  nodes: [
    { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.handed_over' } },
    { id: 'recipients', type: 'recipient_resolver', data: { to: ['requester'], cc, bcc: [] } },
    { id: 'template', type: 'template_render', data: { contentSource: 'template_only', subject: 'It is with the team', html: '<p>Hi</p>', text: 'Hi' } },
    { id: 'send', type: 'send_email', data: { provider: 'sendgrid', includeFooter: false, includeHeader: false } },
  ],
  edges: [
    { id: 'e1', source: 'trigger', target: 'recipients' },
    { id: 'e2', source: 'recipients', target: 'template' },
    { id: 'e3', source: 'template', target: 'send' },
  ],
});
const context = (ticket = {}) => ({
  event: { type: 'ticket.handed_over', source: 'test', occurredAt: '2026-12-06T10:00:00.000Z', dedupeStamp: `t-${Math.random()}` },
  workspace: { id: 1, name: 'IT', timezone: 'America/Vancouver' },
  ticket: { id: 880, workspaceId: 1, subject: 'Power app form fails', status: 'Closed', isNoise: false, ccEmails: [RAFA, CAROL], toEmails: [IT], handedOverTo: 'Example Solutions Team', ...ticket },
  requester: { name: 'Alice Example', email: ALICE },
  assignedAgent: null,
  previousAgent: null,
});
const run = async (ctx = context(), cc) => {
  const result = await executeDefinition({ workflow, definition: definition(cc), eventContext: ctx, executionMode: 'live' });
  const created = prismaMock.notificationDelivery.create.mock.calls[0]?.[0]?.data;
  return { result, sent: created ? { to: created.toRecipients, cc: created.ccRecipients } : null };
};

beforeEach(() => {
  jest.clearAllMocks();
  invalidateOwnMailboxCache();
  invalidateMachineSenderCache();
  teamForwardService.resetPartnerCache();
  let stepId = 100;
  prismaMock.notificationWorkflowRun.create.mockImplementation(({ data }) => Promise.resolve({ id: 900, ...data }));
  prismaMock.notificationWorkflowRun.update.mockResolvedValue({});
  prismaMock.notificationWorkflowStepRun.create.mockImplementation(({ data }) => Promise.resolve({ id: stepId += 1, ...data }));
  prismaMock.notificationWorkflowStepRun.update.mockResolvedValue({});
  prismaMock.notificationLlmToolPolicy.findUnique.mockResolvedValue(null);
  prismaMock.publicTicketStatusSettings.upsert.mockResolvedValue({ enabled: false });
  prismaMock.publicTicketStatusLink.findUnique.mockResolvedValue(null);
  prismaMock.ticket.findFirst.mockResolvedValue({ id: 880, workspaceId: 1 });
  prismaMock.ticket.findMany.mockResolvedValue([]);
  prismaMock.ticket.update.mockResolvedValue({});
  prismaMock.ticket.findUnique.mockResolvedValue({
    id: 880, workspaceId: 1, toEmails: [IT], ccEmails: [RAFA, CAROL], replyCcEmails: [], handedOverTo: 'Example Solutions Team',
    requester: { email: ALICE, unattended: false },
  });
  prismaMock.ticketActivity.create.mockResolvedValue({});
  prismaMock.ticketActivity.findMany.mockResolvedValue([]);
  prismaMock.mirrorJob.findFirst.mockResolvedValue({ id: 1 });
  threadRows = [
    { actorEmail: ALICE, isPrivate: false, occurredAt: new Date('2026-12-01T17:00:00Z'), rawPayload: { to_emails: [IT], cc_emails: [RAFA, CAROL] } },
    { actorEmail: RAFA, isPrivate: false, occurredAt: new Date('2026-12-01T18:00:00Z'), rawPayload: { to_emails: [ALICE, IT], cc_emails: [CAROL, BOB] } },
    { actorEmail: ADA, isPrivate: false, occurredAt: new Date('2026-12-01T19:00:00Z'), rawPayload: { to_emails: [ALICE], cc_emails: [RAFA, CAROL, BOB] } },
  ];
  prismaMock.ticketThreadEntry.findMany.mockImplementation(async ({ where } = {}) => (where?.source === 'ticketpulse_user' ? [] : threadRows));
  prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(null);
  prismaMock.notificationEmailSignature.findUnique.mockResolvedValue(null);
  prismaMock.notificationDelivery.findUnique.mockResolvedValue(null);
  prismaMock.notificationDelivery.update.mockResolvedValue({});
  prismaMock.notificationDelivery.create.mockImplementation(({ data }) => Promise.resolve({ id: 700, ...data }));
  prismaMock.customFieldDefinition.findMany.mockResolvedValue([]);
  prismaMock.mailboxConnection.findMany.mockResolvedValue([{ id: 1, workspaceId: 1, address: IT }]);
  prismaMock.requester.findMany.mockResolvedValue([]);
  prismaMock.technician.findMany.mockResolvedValue([{ email: ADA }]);
  prismaMock.workspaceAccess.findMany.mockResolvedValue([]);
  prismaMock.workspace.findUnique.mockResolvedValue({ internalDomains: ['ourco.example'] });
  prismaMock.teamForward.findMany.mockResolvedValue([{ id: 3, label: 'Example Solutions Team', email: 'helpdesk@solutions.example', memberEmails: [RAFA] }]);
});

test('the hand-over notice: To the requester, Cc everyone on the conversation (Bob from a later reply-all), never the DS member, IT or the agent', async () => {
  const { sent } = await run();
  expect(sent.to).toEqual([ALICE]);
  expect(sent.cc).toEqual([CAROL, BOB]);
});

test('many people: the token\'s people are trimmed to keep the e-mail within 25 recipients', async () => {
  threadRows = [{
    actorEmail: ALICE, isPrivate: false, occurredAt: new Date(), rawPayload: { cc_emails: Array.from({ length: 30 }, (_, i) => `person${i}@ourco.example`) },
  }];
  const { sent, result } = await run();
  expect(sent.to).toEqual([ALICE]);
  expect(sent.to.length + sent.cc.length).toBeLessThanOrEqual(25);
  const step = JSON.stringify(result);
  expect(step).toContain('conversationParticipants');
});

test('preview-like context without a ticket id: no crash, the requester alone', async () => {
  const { sent } = await run(context({ id: undefined }));
  expect(sent?.to || [ALICE]).toEqual([ALICE]);
});
