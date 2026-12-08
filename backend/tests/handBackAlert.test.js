import { jest } from '@jest/globals';

// The hand-back alert (8 Dec 2026): "<Writer> wrote to IT again on <ref>,
// which you handed to <team> on <date>." Teams + e-mail, once per reply, one
// alert_sent row of kind 'handback'. Invented people only.

const prismaMock = { ticketActivity: { findFirst: jest.fn(), create: jest.fn() } };
const teamsMock = { sendAgentAlert: jest.fn() };
const mailMock = { sendTransactionalEmail: jest.fn() };
const activityRepoMock = { create: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/agentCompetencyService.js', () => ({ resolveAgentTechnician: jest.fn() }));
jest.unstable_mockModule('../src/services/urgentResponse/onCallNow.js', () => ({ isOnCallNow: jest.fn() }));
jest.unstable_mockModule('../src/services/teamsNotificationService.js', () => ({ default: teamsMock }));
jest.unstable_mockModule('../src/services/transactionalEmailService.js', () => mailMock);
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityRepoMock }));

const { default: agentAlertService, handBackAlertParts, pacificShortDay } = await import('../src/services/agentAlertService.js');

const TICKET = { id: 900, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 4321, subject: 'Laptop dock flickers', groupId: null, internalGroupId: null };
const JORDAN = { id: 7, name: 'Jordan Lee', email: 'Jordan.Lee@example.com' };
const INPUT = {
  ticket: TICKET,
  technician: JORDAN,
  writerName: 'Alex Example',
  teamLabel: 'Example Solutions',
  handedOverAt: '2026-12-02T19:00:00Z',
  excerpt: 'Hi, could I also get a design software licence please?',
  suggestion: { reason: 'Asks for a software licence, not the dock.' },
  workspaceName: 'IT',
  key: 'entry:7001',
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.PUBLIC_APP_URL = 'https://tp.example.com';
  prismaMock.ticketActivity.findFirst.mockResolvedValue(null);
  teamsMock.sendAgentAlert.mockResolvedValue({ sent: true, via: 'teams' });
  mailMock.sendTransactionalEmail.mockResolvedValue({ sent: true });
  activityRepoMock.create.mockResolvedValue({ id: 1 });
});

describe('handBackAlertParts (pure)', () => {
  test('the sentence, the new-request reason, the quote and the link', () => {
    const parts = handBackAlertParts({ ...INPUT, ref: 'TP-4321', subject: TICKET.subject, url: 'https://tp.example.com/tickets/900' });
    expect(pacificShortDay('2026-12-02T19:00:00Z')).toBe('Wed 2 Dec');
    expect(parts.sentence).toBe('Alex Example wrote to IT again on TP-4321, which you handed to Example Solutions on Wed 2 Dec.');
    expect(parts.teamsLines[1]).toBe('Looks like a new request: Asks for a software licence, not the dock.');
    expect(parts.teamsLines.at(-1)).toBe('[Open TP-4321](https://tp.example.com/tickets/900)');
    expect(parts.emailHtml).toContain('Looks like a new request:');
    expect(parts.emailHtml).toContain('design software licence');
    // No ticket number in the subject: an answer must never thread onto the ticket.
    expect(parts.emailSubject).toBe('Alex Example wrote to IT again on a ticket you handed over: Laptop dock flickers');
    expect(parts.emailSubject).not.toMatch(/TP-\d+/);
  });

  test('no suggestion → no new-request line; text is escaped', () => {
    const parts = handBackAlertParts({ ...INPUT, suggestion: null, writerName: 'A <b>', ref: 'TP-4321' });
    expect(parts.teamsLines.join(' ')).not.toContain('new request');
    expect(parts.emailHtml).toContain('A &lt;b&gt;');
  });
});

describe('sendHandBackAlert', () => {
  test('Teams and e-mail to the agent, one alert_sent row of kind handback with the once-only key', async () => {
    const out = await agentAlertService.sendHandBackAlert(INPUT);
    expect(out).toEqual({ sent: true, channels: { teams: true, email: true } });
    expect(teamsMock.sendAgentAlert).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 1, technician: JORDAN, url: 'https://tp.example.com/tickets/900' }));
    expect(mailMock.sendTransactionalEmail).toHaveBeenCalledWith(expect.objectContaining({ to: ['jordan.lee@example.com'], replyTo: 'jordan.lee@example.com', label: 'back-from-team alert' }));
    const row = activityRepoMock.create.mock.calls[0][0];
    expect(row).toMatchObject({ ticketId: 900, activityType: 'alert_sent' });
    expect(row.details).toMatchObject({ kind: 'handback', technicianId: 7, handbackKey: 'entry:7001', channels: { sent: ['teams', 'email'], failed: [], queued: [] } });
    expect(row.details.sentence).toBe('Back-from-team alert sent to Jordan Lee by Teams and e-mail: they handed the ticket over, and it came back to them');
  });

  test('Teams off or not connected is not a channel; e-mail alone still goes', async () => {
    teamsMock.sendAgentAlert.mockResolvedValue({ sent: false, reason: 'teams_not_connected' });
    const out = await agentAlertService.sendHandBackAlert(INPUT);
    expect(out).toEqual({ sent: true, channels: { email: true } });
  });

  test('once per reply: a sent alert with the key stops a second one', async () => {
    prismaMock.ticketActivity.findFirst.mockResolvedValue({ id: 3 });
    expect(await agentAlertService.sendHandBackAlert(INPUT)).toEqual({ sent: false, reason: 'duplicate' });
    expect(teamsMock.sendAgentAlert).not.toHaveBeenCalled();
    expect(mailMock.sendTransactionalEmail).not.toHaveBeenCalled();
  });

  test('coordinator audience: the same alert plus "Nobody has it yet"; an admin with no technician row gets the e-mail alone', async () => {
    const parts = handBackAlertParts({
      ...INPUT, ref: 'TP-4321', audience: 'coordinator', handerName: 'Jordan Lee', whyNotHander: 'Jordan Lee is away until Mon 14 Dec.',
    });
    expect(parts.sentence).toBe('Alex Example wrote to IT again on TP-4321, which Jordan Lee handed to Example Solutions on Wed 2 Dec.');
    expect(parts.teamsLines[0]).toBe(`${parts.sentence} Nobody has it yet. Jordan Lee is away until Mon 14 Dec.`);
    expect(parts.teamsLines[1]).toBe('Looks like a new request: Asks for a software licence, not the dock.');
    expect(parts.emailSubject).toMatch(/^Nobody has it: Alex Example wrote to IT again/);
    expect(parts.emailHtml).toContain('as a coordinator of IT');

    const out = await agentAlertService.sendHandBackAlert({
      ...INPUT, technician: { id: null, name: null, email: 'admin.one@example.com' }, audience: 'coordinator', handerName: 'Jordan Lee', key: 'entry:7001:coordinator:admin.one@example.com',
    });
    expect(out).toEqual({ sent: true, channels: { email: true } });
    expect(teamsMock.sendAgentAlert).not.toHaveBeenCalled();
    const details = activityRepoMock.create.mock.calls[0][0].details;
    expect(details).toMatchObject({ kind: 'handback', audience: 'coordinator', technicianId: null, handbackKey: 'entry:7001:coordinator:admin.one@example.com' });
    expect(details.sentence).toMatch(/Back-from-team alert sent to admin\.one@example\.com by e-mail: coordinator/);
  });

  test('a failed send is recorded without the key, so a later copy may retry', async () => {
    teamsMock.sendAgentAlert.mockResolvedValue({ sent: false, reason: 'teams_off' });
    mailMock.sendTransactionalEmail.mockResolvedValue({ sent: false, error: 'mailbox refused' });
    const out = await agentAlertService.sendHandBackAlert(INPUT);
    expect(out.sent).toBe(false);
    const details = activityRepoMock.create.mock.calls[0][0].details;
    expect(details.handbackKey).toBeUndefined();
    expect(details.handbackKeyFailed).toBe('entry:7001');
  });
});
