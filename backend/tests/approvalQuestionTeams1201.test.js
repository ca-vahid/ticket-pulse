import { jest } from '@jest/globals';

/**
 * QA 12-01 — an approval question also reaches the people asked on Teams:
 * a short card (who asked, the question's first lines, a link to the
 * ticket's Approvals tab), under the person's own 'approval_question' choice,
 * mutes, away and quiet hours. Never the author; nobody outside the team.
 */

const prismaMock = {
  notificationWorkspaceSetting: { findUnique: jest.fn() },
  notificationPreference: { findUnique: jest.fn() },
  ticketNotificationMute: { findUnique: jest.fn() },
  teamsDelivery: { create: jest.fn().mockResolvedValue({}), findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
  teamsConversation: { findUnique: jest.fn(), upsert: jest.fn(), update: jest.fn() },
  technician: { findFirst: jest.fn() },
  technicianLeave: { findFirst: jest.fn().mockResolvedValue(null) },
  technicianNotificationPreference: { findUnique: jest.fn().mockResolvedValue(null) },
  workspace: { findUnique: jest.fn().mockResolvedValue({ nativeTicketingEnabled: true }) },
};
const botMock = {
  isTeamsConfigured: jest.fn(() => true),
  teamsConfig: jest.fn(() => ({ appId: 'app', tenantId: 'tenant' })),
  sendToConversation: jest.fn().mockResolvedValue('act-1'),
  cardActivity: jest.fn((card, o) => ({ type: 'message', card, ...o })),
  sendActivityFeed: jest.fn().mockResolvedValue(),
  describeError: (e) => e.message,
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/integrations/teamsBotClient.js', () => ({ default: botMock }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/ticketApprovalService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/statusService.js', () => ({ default: { statusNamesForBase: jest.fn(), resolveBaseStatus: jest.fn() } }));

const { default: svc, EVENTS, effectivePrefs } = await import('../src/services/teamsNotificationService.js');

const ROBIN = { id: 12, name: 'Robin Example', email: 'robin.example@example.com', timezone: 'America/Vancouver', workStartTime: null, workEndTime: null };
const TICKET = { id: 4100, subject: 'Second monitor', origin: 'ticketpulse', nativeNumber: 55 };
const input = (over = {}) => ({
  workspaceId: 1, ticket: TICKET, messageId: 77,
  recipients: [{ email: 'robin.example@example.com', name: 'Robin Example' }],
  askedByName: 'Avery Sample', askedByEmail: 'avery.sample@example.com', excerpt: 'Which desk is it for?', categoryName: 'Hardware',
  ...over,
});
const cardText = () => JSON.stringify(botMock.sendToConversation.mock.calls[0][1].card);

beforeEach(() => {
  jest.clearAllMocks();
  botMock.isTeamsConfigured.mockReturnValue(true);
  botMock.sendToConversation.mockResolvedValue('act-1');
  prismaMock.notificationWorkspaceSetting.findUnique.mockResolvedValue({ workspaceId: 1, teamsEnabled: true, defaults: null });
  prismaMock.notificationPreference.findUnique.mockResolvedValue(null);
  prismaMock.ticketNotificationMute.findUnique.mockResolvedValue(null);
  prismaMock.technician.findFirst.mockResolvedValue(ROBIN);
  prismaMock.teamsConversation.findUnique.mockResolvedValue({ email: ROBIN.email, conversationId: 'conv-1', serviceUrl: 'https://smba/', aadObjectId: 'aad-12' });
  prismaMock.technicianNotificationPreference.findUnique.mockResolvedValue(null);
});

test('a new row people can switch: Teams by default, Teams or Off only', () => {
  const row = EVENTS.find((e) => e.key === 'approval_question');
  expect(row).toMatchObject({ group: 'Approvals', mode: 'teams', modes: ['teams', 'off'] });
  expect(effectivePrefs(null, null).events.approval_question).toBe('teams');
});

test('the card: who asked, the question, and a link to the ticket\'s Approvals tab', async () => {
  const out = await svc.notifyApprovalQuestion(input());
  expect(out).toEqual([{ email: 'robin.example@example.com', status: 'sent' }]);
  const text = cardText();
  expect(text).toContain('Avery Sample asked you a question');
  expect(text).toContain('Which desk is it for?');
  expect(text).toContain('TP-55');
  expect(text).toContain('Open the approval');
  expect(text).toMatch(/\/tickets\/4100\?tab=approvals/);
  expect(prismaMock.teamsDelivery.create).toHaveBeenCalledWith({ data: expect.objectContaining({ eventKey: 'approval_question', status: 'sent', reason: 'approval-question:77:0', ticketId: 4100 }) });
});

test('a reminder says so', async () => {
  await svc.notifyApprovalQuestion(input({ reminder: 2 }));
  expect(cardText()).toContain('Reminder: Avery Sample asked you a question');
  expect(cardText()).toContain('Still waiting for your answer on the Hardware approval');
  expect(prismaMock.teamsDelivery.create).toHaveBeenCalledWith({ data: expect.objectContaining({ reason: 'approval-question:77:2' }) });
});

test('their choice "Off" holds', async () => {
  prismaMock.notificationPreference.findUnique.mockResolvedValue({ events: { approval_question: 'off' }, options: {} });
  expect(await svc.notifyApprovalQuestion(input())).toEqual([{ email: 'robin.example@example.com', status: 'off' }]);
  expect(botMock.sendToConversation).not.toHaveBeenCalled();
});

test('quiet hours hold (recorded as skipped)', async () => {
  prismaMock.technicianNotificationPreference.findUnique.mockResolvedValue({ quietHoursEnabled: true, quietHoursStart: '00:00', quietHoursEnd: '23:59', workspaceId: 1 });
  const out = await svc.notifyApprovalQuestion(input());
  expect(out[0]).toMatchObject({ status: 'skipped', reason: 'quiet_hours' });
  expect(botMock.sendToConversation).not.toHaveBeenCalled();
});

test('someone outside the team, the author, and a workspace with Teams off get no card', async () => {
  prismaMock.technician.findFirst.mockResolvedValueOnce(null);
  expect(await svc.notifyApprovalQuestion(input())).toEqual([{ email: 'robin.example@example.com', status: 'not_a_team_member' }]);
  expect(await svc.notifyApprovalQuestion(input({ recipients: [{ email: 'avery.sample@example.com' }] }))).toEqual([]);
  prismaMock.notificationWorkspaceSetting.findUnique.mockResolvedValue({ workspaceId: 1, teamsEnabled: false, defaults: null });
  expect(await svc.notifyApprovalQuestion(input())).toEqual([{ email: 'robin.example@example.com', status: 'teams_off' }]);
  expect(botMock.sendToConversation).not.toHaveBeenCalled();
});

test('a failed send is recorded, never thrown', async () => {
  botMock.sendToConversation.mockRejectedValue(new Error('boom'));
  const out = await svc.notifyApprovalQuestion(input());
  expect(out).toEqual([{ email: 'robin.example@example.com', status: 'failed' }]);
});
