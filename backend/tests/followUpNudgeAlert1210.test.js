import { jest } from '@jest/globals';

// The follow-up nudge alert (10 Dec 2026): the assignee hears, by Teams and
// e-mail, that the team owes the requester the next step. Same path as the
// hand-back alert; one alert_sent row of kind 'follow_up'. Invented people only.

const prismaMock = { ticketActivity: { findFirst: jest.fn(), create: jest.fn() }, technicianNotificationPreference: { findUnique: jest.fn() } };
const onCallMock = jest.fn();
const teamsMock = { sendAgentAlert: jest.fn() };
const mailMock = { sendTransactionalEmail: jest.fn() };
const activityRepoMock = { create: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/agentCompetencyService.js', () => ({ resolveAgentTechnician: jest.fn() }));
jest.unstable_mockModule('../src/services/urgentResponse/onCallNow.js', () => ({ isOnCallNow: onCallMock }));
jest.unstable_mockModule('../src/services/teamsNotificationService.js', () => ({ default: teamsMock }));
jest.unstable_mockModule('../src/services/transactionalEmailService.js', () => mailMock);
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityRepoMock }));

const { default: agentAlertService, followUpNudgeAlertParts } = await import('../src/services/agentAlertService.js');

const TICKET = { id: 80, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 5001, subject: 'Docking station', groupId: null, internalGroupId: null };
const PRIYA = { id: 7, name: 'Priya Nair', email: 'Priya.Nair@example.com' };
const SENTENCE = 'Not reminding Alex Kim: your last message promised an update, and your note says the work is done. Reply and resolve?';

beforeEach(() => {
  jest.clearAllMocks();
  process.env.PUBLIC_APP_URL = 'https://tp.example.com';
  prismaMock.ticketActivity.findFirst.mockResolvedValue(null);
  prismaMock.technicianNotificationPreference.findUnique.mockResolvedValue(null);
  onCallMock.mockResolvedValue(false);
  teamsMock.sendAgentAlert.mockResolvedValue({ sent: true, via: 'teams' });
  mailMock.sendTransactionalEmail.mockResolvedValue({ sent: true });
  activityRepoMock.create.mockResolvedValue({ id: 1 });
});

test('the words: the note\'s sentence, the draft line, the link; no ticket number in the e-mail subject', () => {
  const parts = followUpNudgeAlertParts({ cause: 'reminder_guard', sentence: SENTENCE, ref: 'TP-5001', subject: 'Docking station', draftStaged: true, url: 'https://tp.example.com/tickets/80' });
  expect(parts.title).toBe('Reminder held back: TP-5001');
  expect(parts.teamsLines[0]).toBe(SENTENCE);
  expect(parts.teamsLines[1]).toMatch(/drafted reply is waiting/);
  expect(parts.teamsLines.at(-1)).toBe('[Open TP-5001](https://tp.example.com/tickets/80)');
  expect(parts.emailSubject).toBe('Ticket Pulse did not remind the requester: you owe the next step: Docking station');
  expect(parts.emailSubject).not.toMatch(/TP-\d+/);
  const done = followUpNudgeAlertParts({ cause: 'done_note', sentence: 'x <b>', ref: 'TP-5001', subject: '[TP-5001] Docking station' });
  expect(done.title).toBe('Work finished, requester not told: TP-5001');
  expect(done.emailSubject).toBe('The requester has not been told the work is done: Docking station');
  expect(done.emailHtml).toContain('x &lt;b&gt;');
});

test('Teams and e-mail to the assignee, one alert_sent row of kind follow_up with the once-only key; a second call is a duplicate', async () => {
  const out = await agentAlertService.sendFollowUpNudgeAlert({ ticket: TICKET, technician: PRIYA, cause: 'reminder_guard', sentence: SENTENCE, draftStaged: true, key: 'note:13' });
  expect(out).toEqual({ sent: true, channels: { teams: true, email: true } });
  expect(teamsMock.sendAgentAlert).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 1, technician: PRIYA, title: 'Reminder held back: TP-5001' }));
  expect(mailMock.sendTransactionalEmail).toHaveBeenCalledWith(expect.objectContaining({ to: ['priya.nair@example.com'], label: 'follow-up nudge' }));
  const row = activityRepoMock.create.mock.calls[0][0];
  expect(row).toMatchObject({ ticketId: 80, activityType: 'alert_sent', details: { kind: 'follow_up', followUpKey: 'note:13', cause: 'reminder_guard' } });
  expect(row.details.sentence).toBe('Follow-up nudge sent to Priya Nair by Teams and e-mail: assignee: the requester reminder was held back, the team owes the next step');
  prismaMock.ticketActivity.findFirst.mockResolvedValue({ id: 1 });
  expect(await agentAlertService.sendFollowUpNudgeAlert({ ticket: TICKET, technician: PRIYA, sentence: SENTENCE, key: 'note:13' })).toEqual({ sent: false, reason: 'duplicate' });
  expect(await agentAlertService.sendFollowUpNudgeAlert({ ticket: TICKET, technician: null, sentence: SENTENCE, key: 'note:13' })).toEqual({ sent: false, reason: 'no_recipient' });
});

test('review I4: in the agent\'s quiet hours nothing is sent (the caller defers it); on call, it goes out', async () => {
  // A window that covers every minute of the day: always "quiet".
  prismaMock.technicianNotificationPreference.findUnique.mockResolvedValue({ quietHoursEnabled: true, quietHoursStart: '00:00', quietHoursEnd: '23:59', quietHoursAllowUrgent: false });
  const tech = { ...PRIYA, timezone: 'America/Vancouver' };
  // 23:59 itself is outside a [00:00, 23:59) window; pin the clock inside it.
  jest.useFakeTimers({ now: new Date('2026-12-10T20:00:00Z'), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'] });
  try {
    expect(await agentAlertService.sendFollowUpNudgeAlert({ ticket: TICKET, technician: tech, sentence: SENTENCE, key: 'note:13' })).toEqual({ sent: false, reason: 'quiet_hours' });
    expect(teamsMock.sendAgentAlert).not.toHaveBeenCalled();
    expect(mailMock.sendTransactionalEmail).not.toHaveBeenCalled();
    expect(activityRepoMock.create).not.toHaveBeenCalled();
    onCallMock.mockResolvedValue(true);
    expect((await agentAlertService.sendFollowUpNudgeAlert({ ticket: TICKET, technician: tech, sentence: SENTENCE, key: 'note:13' })).sent).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});