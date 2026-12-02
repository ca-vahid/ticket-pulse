import { jest } from '@jest/globals';

/**
 * QA 12-01 — approval questions must reach the person asked.
 *  - when reminders fall due (16 business hours, then business-day mornings, max 3)
 *  - the sweep: who is reminded, by which channels, the activity row as the ledger
 *  - waitingOnMe: the questions waiting for the signed-in person's answer
 * Dates are in 2025 (BC permanent UTC-7 from Nov 2026; this machine's ICU may be stale).
 */

const prismaMock = {
  approvalMessage: { findMany: jest.fn() },
  ticketApproval: { findMany: jest.fn() },
  ticketActivity: { findMany: jest.fn(), count: jest.fn(), create: jest.fn(), update: jest.fn() },
  ticket: { findMany: jest.fn() },
  approvalCategory: { findUnique: jest.fn() },
  workspace: { findUnique: jest.fn() },
  businessHour: { findMany: jest.fn() },
  holiday: { findMany: jest.fn() },
  appSettings: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
  $queryRaw: jest.fn(),
  $transaction: jest.fn(),
};
prismaMock.$transaction.mockImplementation(async (fn) => fn(prismaMock));
const activityMock = { create: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const svc = await import('../src/services/approvalQuestionService.js');

const t = (iso) => new Date(iso);
// Mon–Fri 08:00–17:00 Pacific, no holidays.
const HOURS = [1, 2, 3, 4, 5].map((d) => ({ dayOfWeek: d, startTime: '08:00', endTime: '17:00', timezone: 'America/Vancouver', isEnabled: true }));
const CAL = { timezone: 'America/Vancouver', byDay: new Map(HOURS.map((h) => [h.dayOfWeek, h])), isHolidayDate: () => false };

describe('when a reminder is due', () => {
  test('asked Monday 6:59 PM: 16 business hours run out Wednesday 3 PM, so the first reminder is Thursday 8 AM', async () => {
    const askedAt = t('2025-03-04T02:59:00Z'); // Mon 3 Mar 2025 18:59 PST
    expect(await svc.nextReminderAt({ askedAt, sent: 0, calendar: CAL })).toEqual(t('2025-03-06T16:00:00Z')); // Thu 08:00 PST
  });

  test('then once per business day: Friday, then Monday (across the DST change), then no more', async () => {
    const askedAt = t('2025-03-04T02:59:00Z');
    expect(await svc.nextReminderAt({ askedAt, sent: 1, lastSentAt: t('2025-03-06T16:05:00Z'), calendar: CAL })).toEqual(t('2025-03-07T16:00:00Z')); // Fri 08:00 PST
    expect(await svc.nextReminderAt({ askedAt, sent: 2, lastSentAt: t('2025-03-07T16:05:00Z'), calendar: CAL })).toEqual(t('2025-03-10T15:00:00Z')); // Mon 08:00 PDT
    expect(await svc.nextReminderAt({ askedAt, sent: 3, lastSentAt: t('2025-03-10T15:05:00Z'), calendar: CAL })).toBeNull();
  });

  test('no business hours set: 16 wall-clock hours, then the next weekday morning at 08:00 Pacific', async () => {
    const askedAt = t('2025-03-04T02:59:00Z'); // Mon 18:59 → Tue 10:59 → Wed 08:00
    expect(await svc.nextReminderAt({ askedAt, sent: 0, calendar: null })).toEqual(t('2025-03-05T16:00:00Z'));
    // Friday afternoon → the weekend is skipped.
    expect(await svc.nextReminderAt({ askedAt: t('2025-03-07T22:00:00Z'), sent: 0, calendar: null })).toEqual(t('2025-03-10T15:00:00Z'));
  });
});

describe('waitingFor (who still owes an answer)', () => {
  const q = { id: 10, requestGroupId: 'g1', authorEmail: 'avery.sample@example.com', toEmails: ['robin.example@example.com', 'jordan.test@example.com'] };
  test('in To, nothing since → waiting', () => {
    expect(svc.waitingFor(q, [], 'robin.example@example.com')).toBe(true);
    expect(svc.waitingFor(q, [], 'ROBIN.EXAMPLE@example.com')).toBe(true);
  });
  test('any answer to the question closes it for everyone', () => {
    expect(svc.waitingFor(q, [{ id: 11, requestGroupId: 'g1', kind: 'answer', inReplyToId: 10, authorEmail: 'jordan.test@example.com' }], 'robin.example@example.com')).toBe(false);
  });
  test('a later message by that person counts; someone else\'s comment does not', () => {
    expect(svc.waitingFor(q, [{ id: 12, requestGroupId: 'g1', kind: 'comment', authorEmail: 'robin.example@example.com' }], 'robin.example@example.com')).toBe(false);
    expect(svc.waitingFor(q, [{ id: 12, requestGroupId: 'g1', kind: 'comment', authorEmail: 'jordan.test@example.com' }], 'robin.example@example.com')).toBe(true);
    // An earlier message, or one on another request, does not count.
    expect(svc.waitingFor(q, [{ id: 9, requestGroupId: 'g1', kind: 'comment', authorEmail: 'robin.example@example.com' }], 'robin.example@example.com')).toBe(true);
    expect(svc.waitingFor(q, [{ id: 13, requestGroupId: 'g2', kind: 'answer', inReplyToId: 10, authorEmail: 'robin.example@example.com' }], 'robin.example@example.com')).toBe(true);
  });
  test('Cc, the author and strangers are never "waiting"', () => {
    expect(svc.waitingFor(q, [], 'avery.sample@example.com')).toBe(false);
    expect(svc.waitingFor(q, [], 'casey.placeholder@example.com')).toBe(false);
  });
});

const QUESTION = {
  id: 77, workspaceId: 1, ticketId: 4100, approvalId: 301, requestGroupId: 'grp-9', kind: 'question', audience: 'internal',
  authorEmail: 'avery.sample@example.com', authorName: 'Avery Sample', authorRole: 'approver',
  bodyText: 'Which desk is it for? '.repeat(20), toEmails: ['robin.example@example.com'], ccEmails: [],
  createdAt: t('2025-03-04T02:59:00Z'),
};
const OPEN_ROW = { id: 301, ticketId: 4100, workspaceId: 1, status: 'pending', requestGroupId: 'grp-9', approvalCategoryId: 7, approverEmail: 'avery.sample@example.com', requestedBy: 'robin.example@example.com' };

describe('waitingOnMe', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.approvalMessage.findMany.mockReset();
    prismaMock.approvalMessage.findMany
      .mockResolvedValueOnce([QUESTION]) // the questions addressed to me
      .mockResolvedValueOnce([]); // nothing since
    prismaMock.ticketApproval.findMany.mockResolvedValue([OPEN_ROW]);
    prismaMock.ticket.findMany.mockResolvedValue([{ id: 4100, subject: 'Second monitor', origin: 'ticketpulse', nativeNumber: 55, freshserviceTicketId: null }]);
  });

  test('the contract the app reads', async () => {
    const items = await svc.waitingOnMe(1, 'Robin.Example@example.com', { now: t('2025-03-05T00:00:00Z') });
    expect(items).toEqual([{
      ticketId: 4100, ticketRef: 'TP-55', subject: 'Second monitor', approvalId: 301, questionId: 77,
      excerpt: expect.any(String), askedByName: 'Avery Sample', askedAt: '2025-03-04T02:59:00.000Z',
    }]);
    expect(items[0].excerpt.length).toBeLessThanOrEqual(200);
    const where = prismaMock.approvalMessage.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ workspaceId: 1, kind: 'question', toEmails: { has: 'robin.example@example.com' } });
  });

  test('a decided request is not waiting', async () => {
    prismaMock.ticketApproval.findMany.mockResolvedValue([]);
    expect(await svc.waitingOnMe(1, 'robin.example@example.com')).toEqual([]);
  });

  test('the Approvals tab shape', async () => {
    expect(await svc.waitingOnMeForTicket(1, 'robin.example@example.com', 4100)).toEqual({
      questionId: 77, askedByName: 'Avery Sample', askedAt: '2025-03-04T02:59:00.000Z', excerpt: expect.any(String),
    });
    expect(prismaMock.approvalMessage.findMany.mock.calls[0][0].where.ticketId).toBe(4100);
  });

  test('fails closed: if what came after cannot be read, nothing is shown as waiting', async () => {
    prismaMock.approvalMessage.findMany.mockReset();
    prismaMock.approvalMessage.findMany.mockResolvedValueOnce([QUESTION]).mockRejectedValueOnce(new Error('db down'));
    expect(await svc.waitingOnMe(1, 'robin.example@example.com')).toEqual([]);
  });

  test('no e-mail, no work', async () => {
    expect(await svc.waitingOnMe(1, '')).toEqual([]);
    expect(prismaMock.approvalMessage.findMany).not.toHaveBeenCalled();
  });
});

describe('the morning send window', () => {
  test('with a calendar: the day\'s opening time to two hours later', () => {
    expect(svc.inSendWindow(t('2025-03-06T15:59:00Z'), { calendar: CAL })).toBe(false); // Thu 07:59 PST
    expect(svc.inSendWindow(t('2025-03-06T16:00:00Z'), { calendar: CAL })).toBe(true); // 08:00
    expect(svc.inSendWindow(t('2025-03-06T17:59:00Z'), { calendar: CAL })).toBe(true); // 09:59
    expect(svc.inSendWindow(t('2025-03-06T18:00:00Z'), { calendar: CAL })).toBe(false); // 10:00
    expect(svc.inSendWindow(t('2025-03-08T16:30:00Z'), { calendar: CAL })).toBe(false); // Saturday
  });
  test('a day that closes earlier than start + 2 h closes the window', () => {
    const short = { ...CAL, byDay: new Map([[4, { dayOfWeek: 4, startTime: '08:00', endTime: '09:00' }]]) };
    expect(svc.inSendWindow(t('2025-03-06T16:30:00Z'), { calendar: short })).toBe(true); // 08:30
    expect(svc.inSendWindow(t('2025-03-06T17:10:00Z'), { calendar: short })).toBe(false); // 09:10
  });
  test('no calendar: Monday–Friday 08:00–10:00 Pacific, across the DST change', () => {
    expect(svc.inSendWindow(t('2025-03-07T16:30:00Z'))).toBe(true); // Fri 08:30 PST
    expect(svc.inSendWindow(t('2025-03-10T15:30:00Z'))).toBe(true); // Mon 08:30 PDT
    expect(svc.inSendWindow(t('2025-03-10T16:30:00Z'))).toBe(true); // Mon 09:30 PDT
    expect(svc.inSendWindow(t('2025-03-10T17:30:00Z'))).toBe(false); // Mon 10:30 PDT
    expect(svc.inSendWindow(t('2025-03-09T16:30:00Z'))).toBe(false); // Sunday
  });
});

describe('the reminder sweep', () => {
  const ROBIN = { role: 'agent', email: 'robin.example@example.com', name: 'Robin Example' };
  const conversation = {
    participants: jest.fn(),
    sendQuestionReminder: jest.fn(),
  };
  const teams = { notifyApprovalQuestion: jest.fn() };
  const sweep = (now) => svc.sweepQuestionReminders({ now, conversation, teams });
  const ledgerRow = () => prismaMock.ticketActivity.create.mock.calls[0][0].data;

  beforeEach(() => {
    jest.clearAllMocks();
    svc._resetReminderState();
    prismaMock.approvalMessage.findMany.mockReset();
    prismaMock.approvalMessage.findMany.mockResolvedValueOnce([QUESTION]).mockResolvedValueOnce([]);
    prismaMock.ticketApproval.findMany.mockReset();
    prismaMock.ticketApproval.findMany.mockResolvedValue([OPEN_ROW]);
    prismaMock.ticketActivity.findMany.mockReset();
    prismaMock.ticketActivity.findMany.mockResolvedValue([]);
    prismaMock.ticketActivity.count.mockResolvedValue(0);
    prismaMock.ticketActivity.create.mockReset();
    prismaMock.ticketActivity.create.mockImplementation(async ({ data }) => ({ id: 9001, ...data }));
    prismaMock.ticketActivity.update.mockResolvedValue({});
    prismaMock.$queryRaw.mockResolvedValue([{ locked: true }]);
    prismaMock.appSettings.findUnique.mockResolvedValue({ key: 'approval_question_reminders_since', value: '2025-01-01T00:00:00.000Z' });
    prismaMock.approvalCategory.findUnique.mockResolvedValue({ name: 'Hardware' });
    prismaMock.businessHour.findMany.mockResolvedValue(HOURS);
    prismaMock.holiday.findMany.mockResolvedValue([]);
    conversation.participants.mockResolvedValue({ ticket: { id: 4100, subject: 'Second monitor', origin: 'ticketpulse', nativeNumber: 55 }, requester: { role: 'requester', email: 'pat.requester@example.com' }, agent: ROBIN, approvers: [] });
    conversation.sendQuestionReminder.mockResolvedValue(true);
    teams.notifyApprovalQuestion.mockResolvedValue([{ email: ROBIN.email, status: 'sent' }]);
  });

  test('not before the first business-day morning after 16 business hours', async () => {
    const out = await sweep(t('2025-03-06T15:55:00Z')); // Thu 07:55 PST
    expect(out.reminded).toBe(0);
    expect(conversation.sendQuestionReminder).not.toHaveBeenCalled();
  });

  test('due: the ledger row is claimed FIRST, then e-mail + Teams; the row then says what went — no message text', async () => {
    const out = await sweep(t('2025-03-06T16:05:00Z')); // Thu 08:05 PST
    expect(out.reminded).toBe(1);
    // Claim before send.
    expect(prismaMock.ticketActivity.create.mock.invocationCallOrder[0]).toBeLessThan(conversation.sendQuestionReminder.mock.invocationCallOrder[0]);
    expect(prismaMock.$queryRaw).toHaveBeenCalled(); // the advisory lock
    expect(conversation.sendQuestionReminder).toHaveBeenCalledWith(OPEN_ROW, expect.anything(), QUESTION, ROBIN, { reminder: 1 });
    expect(teams.notifyApprovalQuestion).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 1, messageId: 77, recipients: [{ email: ROBIN.email, name: 'Robin Example' }], askedByName: 'Avery Sample', reminder: 1, categoryName: 'Hardware',
    }));
    expect(ledgerRow()).toMatchObject({ ticketId: 4100, activityType: 'approval_question_reminder', performedBy: 'Ticket Pulse' });
    expect(ledgerRow().details).toMatchObject({ messageId: 77, approvalId: 301, requestGroupId: 'grp-9', recipient: { name: 'Robin Example', email: ROBIN.email }, reminder: 1, maxReminders: 3, channels: [] });
    const updated = prismaMock.ticketActivity.update.mock.calls[0][0];
    expect(updated.where).toEqual({ id: 9001 });
    expect(updated.data.details).toMatchObject({ channels: ['e-mail', 'Teams'], summary: 'Reminder 1 of 3 sent to Robin Example (e-mail and Teams) about Avery Sample\'s question' });
    for (const d of [ledgerRow().details, updated.data.details]) {
      expect(d).not.toHaveProperty('excerpt');
      expect(JSON.stringify(d)).not.toContain('Which desk');
    }
  });

  test('outside the morning window it waits for the next working morning', async () => {
    expect((await sweep(t('2025-03-06T18:30:00Z'))).reminded).toBe(0); // Thu 10:30 PST
    expect(prismaMock.ticketActivity.create).not.toHaveBeenCalled();
    prismaMock.approvalMessage.findMany.mockResolvedValueOnce([QUESTION]).mockResolvedValueOnce([]);
    expect((await sweep(t('2025-03-07T16:10:00Z'))).reminded).toBe(1); // Fri 08:10 PST
  });

  test('the second waits for the next business day; after three, nothing more', async () => {
    prismaMock.ticketActivity.findMany.mockResolvedValue([{ performedAt: t('2025-03-06T16:05:00Z'), details: { messageId: 77, recipient: { email: ROBIN.email } } }]);
    prismaMock.ticketActivity.count.mockResolvedValue(1);
    expect((await sweep(t('2025-03-06T17:00:00Z'))).reminded).toBe(0); // same Thursday morning
    prismaMock.approvalMessage.findMany.mockResolvedValueOnce([QUESTION]).mockResolvedValueOnce([]);
    expect((await sweep(t('2025-03-07T16:01:00Z'))).reminded).toBe(1); // Friday morning
    expect(conversation.sendQuestionReminder.mock.calls[0][4]).toEqual({ reminder: 2 });

    prismaMock.ticketActivity.findMany.mockResolvedValue([1, 2, 3].map((n) => ({ performedAt: t(`2025-03-0${5 + n}T16:05:00Z`), details: { messageId: 77, recipient: { email: ROBIN.email } } })));
    prismaMock.approvalMessage.findMany.mockResolvedValueOnce([QUESTION]).mockResolvedValueOnce([]);
    expect((await sweep(t('2025-03-12T16:05:00Z'))).reminded).toBe(0);
  });

  test('answered, or the request no longer open → no reminder', async () => {
    prismaMock.approvalMessage.findMany.mockReset();
    prismaMock.approvalMessage.findMany.mockResolvedValueOnce([QUESTION]).mockResolvedValueOnce([{ id: 80, requestGroupId: 'grp-9', kind: 'answer', inReplyToId: 77, authorEmail: ROBIN.email }]);
    expect((await sweep(t('2025-03-06T16:05:00Z'))).reminded).toBe(0);
    prismaMock.approvalMessage.findMany.mockResolvedValueOnce([QUESTION]).mockResolvedValueOnce([]);
    prismaMock.ticketApproval.findMany.mockResolvedValue([]);
    expect((await sweep(t('2025-03-06T16:05:00Z'))).reminded).toBe(0);
    expect(prismaMock.ticketActivity.create).not.toHaveBeenCalled();
  });

  test('only people still on the request: an approver whose own row is closed (escalated / forwarded / superseded) is skipped, and remembered', async () => {
    const q = { ...QUESTION, authorEmail: 'robin.example@example.com', authorName: 'Robin Example', toEmails: ['jordan.test@example.com'] };
    prismaMock.approvalMessage.findMany.mockReset();
    prismaMock.approvalMessage.findMany.mockResolvedValueOnce([q]).mockResolvedValueOnce([]);
    // jordan.test's own row was escalated: only Avery's row is open.
    const out = await sweep(t('2025-03-06T16:05:00Z'));
    expect(out).toMatchObject({ reminded: 0, skipped: 1 });
    expect(conversation.participants).not.toHaveBeenCalled();
    prismaMock.approvalMessage.findMany.mockResolvedValueOnce([q]).mockResolvedValueOnce([]);
    expect((await sweep(t('2025-03-06T16:10:00Z'))).skipped).toBe(0); // remembered: not even counted again
    expect(svc.stillOnRequest('jordan.test@example.com', [OPEN_ROW])).toBe(false);
    expect(svc.stillOnRequest('avery.sample@example.com', [OPEN_ROW])).toBe(true); // own row open
    expect(svc.stillOnRequest('robin.example@example.com', [OPEN_ROW])).toBe(true); // the requesting agent
  });

  test('only internal questions are scanned; the requester is never sent an internal reminder', async () => {
    await sweep(t('2025-03-06T16:05:00Z'));
    expect(prismaMock.approvalMessage.findMany.mock.calls[0][0].where).toMatchObject({ kind: 'question', audience: 'internal' });
    prismaMock.approvalMessage.findMany.mockResolvedValueOnce([{ ...QUESTION, toEmails: ['pat.requester@example.com'] }]).mockResolvedValueOnce([]);
    conversation.sendQuestionReminder.mockClear();
    const out = await sweep(t('2025-03-06T16:05:00Z'));
    expect(out.reminded).toBe(0);
    expect(conversation.sendQuestionReminder).not.toHaveBeenCalled();
  });

  test('backlog: only questions asked after the feature first ran', async () => {
    prismaMock.appSettings.findUnique.mockResolvedValue({ value: '2025-03-05T00:00:00.000Z' });
    await sweep(t('2025-03-06T16:05:00Z'));
    expect(prismaMock.approvalMessage.findMany.mock.calls[0][0].where.createdAt.gt).toEqual(t('2025-03-05T00:00:00Z'));
  });

  test('backlog moment missing → written as now (nothing older is reminded); unreadable → now', async () => {
    prismaMock.appSettings.findUnique.mockResolvedValue(null);
    prismaMock.appSettings.create.mockResolvedValue({});
    const now = t('2025-03-06T16:05:00Z');
    expect(await svc.remindersSince(now)).toEqual(now);
    expect(prismaMock.appSettings.create).toHaveBeenCalledWith({ data: expect.objectContaining({ key: 'approval_question_reminders_since', value: now.toISOString() }) });
    svc._resetReminderState();
    prismaMock.appSettings.findUnique.mockRejectedValue(new Error('db down'));
    expect(await svc.remindersSince(now)).toEqual(now);
  });

  test('fails closed: an unreadable ledger or request state stops the sweep, nothing is sent', async () => {
    prismaMock.ticketActivity.findMany.mockRejectedValue(new Error('db down'));
    expect(await sweep(t('2025-03-06T16:05:00Z'))).toMatchObject({ reminded: 0, aborted: true });
    prismaMock.ticketActivity.findMany.mockResolvedValue([]);
    prismaMock.approvalMessage.findMany.mockReset();
    prismaMock.approvalMessage.findMany.mockResolvedValueOnce([QUESTION]).mockRejectedValueOnce(new Error('db down'));
    expect(await sweep(t('2025-03-06T16:05:00Z'))).toMatchObject({ reminded: 0, aborted: true });
    expect(conversation.sendQuestionReminder).not.toHaveBeenCalled();
    expect(teams.notifyApprovalQuestion).not.toHaveBeenCalled();
  });

  test('a claim that cannot be written stops the sweep before anything is sent', async () => {
    prismaMock.ticketActivity.create.mockRejectedValueOnce(new Error('insert failed'));
    expect(await sweep(t('2025-03-06T16:05:00Z'))).toMatchObject({ reminded: 0, aborted: true });
    expect(conversation.sendQuestionReminder).not.toHaveBeenCalled();
    prismaMock.approvalMessage.findMany.mockResolvedValueOnce([QUESTION]).mockResolvedValueOnce([]);
    prismaMock.ticketActivity.create.mockResolvedValueOnce(null);
    expect(await sweep(t('2025-03-06T16:05:00Z'))).toMatchObject({ reminded: 0, aborted: true });
    expect(conversation.sendQuestionReminder).not.toHaveBeenCalled();
  });

  test('two instances: the lock is held elsewhere, or the reminder was already claimed → skipped, never sent twice', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([{ locked: false }]);
    expect(await sweep(t('2025-03-06T16:05:00Z'))).toMatchObject({ reminded: 0, skipped: 1 });
    prismaMock.approvalMessage.findMany.mockResolvedValueOnce([QUESTION]).mockResolvedValueOnce([]);
    prismaMock.ticketActivity.count.mockResolvedValueOnce(1); // another instance wrote reminder 1 a moment ago
    expect(await sweep(t('2025-03-06T16:05:00Z'))).toMatchObject({ reminded: 0, skipped: 1 });
    expect(prismaMock.ticketActivity.create).not.toHaveBeenCalled();
    expect(conversation.sendQuestionReminder).not.toHaveBeenCalled();
  });

  test('nothing could be delivered: the claimed row stays (no retry every five minutes), with no channels', async () => {
    conversation.sendQuestionReminder.mockResolvedValue(false);
    teams.notifyApprovalQuestion.mockResolvedValue([{ email: ROBIN.email, status: 'off' }]);
    await sweep(t('2025-03-06T16:05:00Z'));
    expect(prismaMock.ticketActivity.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.ticketActivity.update.mock.calls[0][0].data.details.channels).toEqual([]);
  });
});
