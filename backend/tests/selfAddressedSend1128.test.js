/**
 * A Ticket Pulse e-mail sent to the very mailbox it is sent from (28 Nov 2026).
 * Its copy lands in that mailbox's Inbox From the mailbox itself, and intake now
 * files such a copy on its ticket unless it can prove the copy ours. So the
 * transport takes the mailbox (aliases, +tags) off the lists, keeps threading for
 * everyone else, and the send carries our header; with nobody else on it, nothing
 * is sent. Every other send is unchanged. Invented addresses only.
 */
import { jest } from '@jest/globals';

const prismaMock = {
  mailboxConnection: { findFirst: jest.fn() },
  ticketThreadEntry: { findMany: jest.fn().mockResolvedValue([]), update: jest.fn().mockResolvedValue({}) },
};
const sendMailAsMailboxMock = jest.fn();
const sendgridSendEmailMock = jest.fn();
const aliasesMock = jest.fn(async () => []);

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/workspaceEmailIdentityService.js', () => ({ resolveFromName: jest.fn(async () => 'IT Helpdesk') }));
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({ default: { isConfigured: () => true, sendMailAsMailbox: sendMailAsMailboxMock } }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({ default: { sendEmail: sendgridSendEmailMock }, sendEmail: sendgridSendEmailMock }));
jest.unstable_mockModule('../src/services/emailHealthService.js', () => ({ default: { recordSuccess: jest.fn(async () => undefined), recordFailure: jest.fn(async () => undefined) } }));
jest.unstable_mockModule('../src/services/mailboxAliasService.js', () => ({ getMailboxAliases: aliasesMock }));
jest.unstable_mockModule('../src/services/emailThreadingService.js', () => ({
  threadingHeadersForTicket: jest.fn(async () => ({ inReplyTo: '<question@client.example>', references: ['<question@client.example>'] })),
  plusAddressReplyTo: jest.fn(() => null),
  storeEntryMessageId: jest.fn(async () => true),
}));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { deliverTransactionalEmail, sendTransactionalEmail, addressesItself } = await import('../src/services/transactionalEmailService.js');

const IT = 'it@ourco.example';
const ticket = { id: 880, workspaceId: 2, origin: 'ticketpulse', nativeNumber: 3101 };

beforeEach(() => {
  jest.clearAllMocks();
  aliasesMock.mockResolvedValue([]);
  prismaMock.mailboxConnection.findFirst.mockResolvedValue({ id: 9, address: IT, mode: 'both' });
  sendMailAsMailboxMock.mockResolvedValue({ internetMessageId: '<tp-1-a@ourco.example>' });
  sendgridSendEmailMock.mockResolvedValue({ messageId: null });
});

test('addressesItself: the address, any +tag, an also-known-as address, "Name <address>"', async () => {
  expect(await addressesItself(IT, ['jo@client.example'])).toBe(false);
  expect(await addressesItself(IT, ['IT Helpdesk <IT@ourco.example>'])).toBe(true);
  expect(await addressesItself(IT, ['it+tp3101@ourco.example'])).toBe(true);
  aliasesMock.mockResolvedValue(['helpdesk@ourco.example']);
  expect(await addressesItself(IT, ['helpdesk@ourco.example'], 9)).toBe(true);
  expect(await addressesItself(null, [IT])).toBe(false);
});

test('a copy to the sending mailbox: the mailbox comes off the lists, threading is kept for everyone else, our header rides along', async () => {
  aliasesMock.mockResolvedValue(['helpdesk@ourco.example']);
  await deliverTransactionalEmail({
    workspaceId: 2, to: ['jo@client.example'], cc: [IT, 'Helpdesk <helpdesk@ourco.example>', 'sam.other@client.example'], bcc: ['it+tp3101@ourco.example'],
    subject: 'Approval needed [TP-3101]', html: '<p>Hi</p>', label: 'approval', ticket,
  });
  const [, args] = sendMailAsMailboxMock.mock.calls[0];
  expect(args).toMatchObject({
    to: ['jo@client.example'], cc: ['sam.other@client.example'], bcc: [],
    inReplyTo: '<question@client.example>', references: ['<question@client.example>'], headers: { 'X-Ticket-Pulse-Mail': 'notice' },
  });
});

test('the mailbox on To with people on Cc: the first Cc moves up', async () => {
  await deliverTransactionalEmail({ workspaceId: 2, to: [IT], cc: ['jo@client.example', 'sam.other@client.example'], subject: 'S', html: '<p>Hi</p>', label: 'notice' });
  expect(sendMailAsMailboxMock.mock.calls[0][1]).toMatchObject({ to: ['jo@client.example'], cc: ['sam.other@client.example'] });
});

test('"To: the mailbox, Bcc: people": the lists stay (no Bcc shown to the others), our header proves the copy', async () => {
  await deliverTransactionalEmail({ workspaceId: 2, to: [IT], bcc: ['a@client.example', 'b@client.example'], subject: 'S', html: '<p>Hi</p>', label: 'mailbox-hold-digest' });
  expect(sendMailAsMailboxMock.mock.calls[0][1]).toMatchObject({ to: [IT], bcc: ['a@client.example', 'b@client.example'], headers: { 'X-Ticket-Pulse-Mail': 'notice' } });
});

test('nobody but the mailbox itself: not sent, said so, and sendTransactionalEmail reports it not sent', async () => {
  const res = await deliverTransactionalEmail({ workspaceId: 2, to: [IT], cc: ['it+tp1@ourco.example'], subject: 'S', html: '<p>Hi</p>', label: 'alert' });
  expect(res).toMatchObject({ skipped: 'own_mailbox_only', via: 'none' });
  expect(sendMailAsMailboxMock).not.toHaveBeenCalled();
  expect(sendgridSendEmailMock).not.toHaveBeenCalled();
  expect(await sendTransactionalEmail({ workspaceId: 2, to: [IT], subject: 'S', html: '<p>Hi</p>', label: 'alert' })).toEqual({ sent: false, reason: 'own_mailbox_only' });
});

test('an automated (workflow) send keeps its workflow header', async () => {
  await deliverTransactionalEmail({ workspaceId: 2, to: ['jo@client.example', IT], subject: 'S', html: '<p>Hi</p>', label: 'workflow', automated: true });
  expect(sendMailAsMailboxMock.mock.calls[0][1].to).toEqual(['jo@client.example']);
  expect(sendMailAsMailboxMock.mock.calls[0][1].headers).toEqual({ 'X-Ticket-Pulse-Mail': 'workflow' });
});

test('every other send is unchanged: threaded, no header', async () => {
  await deliverTransactionalEmail({ workspaceId: 2, to: ['jo@client.example'], subject: 'Approval needed [TP-3101]', html: '<p>Hi</p>', label: 'approval', ticket });
  const [, args] = sendMailAsMailboxMock.mock.calls[0];
  expect(args.inReplyTo).toBe('<question@client.example>');
  expect(args.references).toEqual(['<question@client.example>']);
  expect(args.headers).toBeUndefined();
});

test('the SendGrid lane: its own From address comes off, with our header', async () => {
  prismaMock.mailboxConnection.findFirst.mockResolvedValue(null); // no Graph mailbox: SendGrid from the given address
  await deliverTransactionalEmail({ workspaceId: 2, to: ['jo@client.example'], bcc: [IT], from: IT, subject: 'S', html: '<p>Hi</p>', label: 'ticket forward' });
  expect(sendgridSendEmailMock.mock.calls[0][0]).toMatchObject({ to: ['jo@client.example'], bcc: [], headers: { 'X-Ticket-Pulse-Mail': 'notice' } });
  sendgridSendEmailMock.mockClear();
  await deliverTransactionalEmail({ workspaceId: 2, to: ['jo@client.example'], from: IT, subject: 'S', html: '<p>Hi</p>', label: 'ticket forward' });
  expect(sendgridSendEmailMock.mock.calls[0][0].headers).toBeUndefined();
});
