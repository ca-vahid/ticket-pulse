import { jest, describe, expect, test, beforeEach } from '@jest/globals';

/**
 * 28 Nov 2026 (self-send review): an agent's in-app reply never Cc's one of our
 * own team mailboxes. A copy to the mailbox would land in its Inbox From the
 * mailbox itself, where intake files such copies on their ticket unless it can
 * prove them ours. Both lanes; the To (the requester) is never touched.
 * Invented addresses on example.com only.
 */
const prismaMock = {
  ticketThreadEntry: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0), update: jest.fn(async () => ({})) },
  ticket: { findUnique: jest.fn(async () => null) },
  mailboxConnection: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
  requester: { findMany: jest.fn(async () => []) },
  ticketAttachment: { findMany: jest.fn(async () => []) },
  notificationDelivery: { create: jest.fn(async () => ({})) },
};
const sendMailAsMailbox = jest.fn(async () => ({ internetMessageId: '<g@example.com>' }));
const sendEmail = jest.fn(async () => ({ messageId: '<m@example.com>', provider: 'sendgrid' }));
const BOX = { id: 7, address: 'it@example.com', mode: 'both', isEnabled: true };
const picker = {
  OUTBOUND_MAILBOX_ORDER: [],
  pickOutboundMailbox: jest.fn(async () => null),
  pickIngestMailbox: jest.fn(async () => null),
  setPrimaryMailbox: jest.fn(),
  sendgridFromAddress: jest.fn(async () => null),
  pickMailboxForTicket: jest.fn(async () => null),
  pickOutboundMailboxForTicket: jest.fn(async () => BOX),
  pickIngestMailboxForTicket: jest.fn(async () => BOX),
};
const graph = { isConfigured: jest.fn(() => true), sendMailAsMailbox, saveSentCopy: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({
  MAX_ATTACHMENT_PAYLOAD_BYTES: 30 * 1024 * 1024, sendEmail, sendAssignmentEmail: jest.fn(), default: { sendEmail, sendAssignmentEmail: jest.fn() },
}));
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({ default: graph }));
jest.unstable_mockModule('../src/services/mailboxPicker.js', () => ({ ...picker, default: picker }));
jest.unstable_mockModule('../src/services/emailHealthService.js', () => ({ default: { recordSuccess: jest.fn(async () => {}), recordFailure: jest.fn(async () => {}) } }));
jest.unstable_mockModule('../src/services/originalRecipientsService.js', () => ({
  ownMailboxAddresses: jest.fn(async () => ['it@example.com', 'helpdesk@example.com', 'facilities@example.com']),
  ownMailboxWorkspaceIds: () => [],
}));
jest.unstable_mockModule('../src/services/workspaceEmailIdentityService.js', () => ({
  resolveFromName: jest.fn(async () => 'IT'),
  resolveReplyFromName: jest.fn(async () => 'Eli Park'),
  default: { resolveFromName: jest.fn(async () => 'IT'), resolveReplyFromName: jest.fn(async () => 'Eli Park') },
}));

const { default: ticketService } = await import('../src/services/ticketService.js');

const ticket = { id: 501, workspaceId: 2, origin: 'ticketpulse', nativeNumber: 1042, subject: 'Laptop will not start', requester: { email: 'priya.nair@example.com' } };
const entry = { id: 900, actorName: 'Eli Park', actorEmail: 'eli.park@example.com', occurredAt: new Date(), bodyHtml: '<p>On it.</p>', bodyText: 'On it.' };
const cc = ['IT@example.com', 'Helpdesk <helpdesk@example.com>', 'facilities+tp9@example.com', 'sam.manager@client.example'];

beforeEach(() => {
  jest.clearAllMocks();
  graph.isConfigured.mockReturnValue(true);
});

describe('an agent reply never Cc’s our own team mailboxes', () => {
  test('Graph lane: the mailbox, an alias and another team mailbox come off the Cc; the person stays', async () => {
    await ticketService._emailRequesterReply(ticket, entry, { cc });
    expect(sendMailAsMailbox).toHaveBeenCalledWith('it@example.com', expect.objectContaining({ to: ['priya.nair@example.com'], cc: ['sam.manager@client.example'] }));
  });

  test('SendGrid lane: the same', async () => {
    graph.isConfigured.mockReturnValue(false);
    await ticketService._emailRequesterReply(ticket, entry, { cc });
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: ['priya.nair@example.com'], cc: ['sam.manager@client.example'] }));
  });
});
