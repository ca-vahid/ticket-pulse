import { jest } from '@jest/globals';

/**
 * Parked tickets (plans/PARKED_BUILD_PLAN.md): a marker, not a status. The
 * ticket goes to Pending (FreshService sees 3), wakes on its date, and a
 * requester reply or any other status change ends the park.
 */
const tx = {
  ticketPark: { update: jest.fn(), create: jest.fn() },
  ticket: { update: jest.fn() },
};
const prismaMock = {
  ticket: { findFirst: jest.fn(), update: jest.fn(), findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
  ticketPark: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn(), update: jest.fn(), create: jest.fn() },
  workspace: { findMany: jest.fn().mockResolvedValue([]) },
  // Audit S1: the sweep no longer touches the Auto-help job queue at all.
  autoHelpJob: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  autoHelpSettings: { findMany: jest.fn().mockResolvedValue([]) },
  $transaction: jest.fn(async (fn) => fn(tx)),
};
const changeStatus = jest.fn().mockResolvedValue({ changed: true });
const updateFsTicket = jest.fn().mockResolvedValue({});
const activityCreate = jest.fn().mockResolvedValue({});
const emitTicketEvent = jest.fn().mockResolvedValue({});
const sendTransactionalEmail = jest.fn().mockResolvedValue({ sent: true });

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
// Audit S1: a drain that never finishes (model calls, 45 s each) - the park
// sweep must neither call it nor wait for it.
const neverEnds = () => new Promise(() => {});
const intakeQueueMock = { drain: jest.fn(neverEnds), catchUp: jest.fn(neverEnds), tick: jest.fn(neverEnds), kick: jest.fn() };
jest.unstable_mockModule('../src/services/autoHelpIntakeService.js', () => ({ default: intakeQueueMock }));
const loggerWarn = jest.fn();
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: loggerWarn, error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: activityCreate } }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: { changeStatus, updateFsTicket, _broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ emitTicketEvent, default: { emitTicketEvent } }));
jest.unstable_mockModule('../src/services/transactionalEmailService.js', () => ({ sendTransactionalEmail }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: { get: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/statusService.js', () => ({
  default: {
    resolveBaseStatus: jest.fn(async (_ws, s) => ({ Open: 'Open', Pending: 'Pending', 'Pending Response': 'Pending', Resolved: 'Resolved', Closed: 'Closed' }[s] ?? null)),
    statusNamesForBase: jest.fn(async () => ['Open', 'Pending']),
  },
}));

const { default: parks, validatePark, parkActor, resolveWakeZone, wakeInstant } = await import('../src/services/ticketParkService.js');

const inDays = (d) => new Date(Date.now() + d * 86400e3);
const TP_TICKET = {
  id: 45000, workspaceId: 1, origin: 'ticketpulse', status: 'Open', subject: 'Transfer: Laura Beamish', dueBy: new Date('2026-10-01T00:00:00Z'),
  nativeNumber: 1700, freshserviceTicketId: 99, parkedUntil: null, parkKind: null, assignedTechId: 12,
  requester: { email: 'hr@bgcengineering.ca' }, assignedTech: { id: 12, name: 'Andrii', email: 'andrii@bgcengineering.ca' },
};

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET });
  prismaMock.ticketPark.findFirst.mockResolvedValue(null);
  tx.ticketPark.create.mockImplementation(async ({ data }) => ({ id: 7, ...data }));
  prismaMock.ticket.update.mockResolvedValue({});
});

describe('validatePark', () => {
  test('six months at most, a reason, a kind; waiting_on needs someone', () => {
    expect(validatePark({ kind: 'until_date', until: inDays(10), reason: 'Transfer effective Oct 5' }).kind).toBe('until_date');
    expect(() => validatePark({ kind: 'until_date', until: inDays(200), reason: 'x' })).toThrow(/six months/);
    expect(() => validatePark({ kind: 'until_date', until: inDays(-1), reason: 'x' })).toThrow(/future/);
    expect(() => validatePark({ kind: 'until_date', until: inDays(3), reason: '  ' })).toThrow(/why/);
    expect(() => validatePark({ kind: 'later', until: inDays(3), reason: 'x' })).toThrow(/kind/);
    expect(() => validatePark({ kind: 'waiting_on', until: inDays(3), reason: 'x' })).toThrow(/who/);
  });

  test('waiting on the requester is not a park — it is Pending Response', () => {
    let err;
    try {
      validatePark({ kind: 'waiting_on', until: inDays(3), reason: 'x', waitingOn: [{ email: 'Req@X.com', name: 'Req' }] }, { requesterEmail: 'req@x.com' });
    } catch (e) { err = e; }
    expect(err.code).toBe('park_requester_use_pending_response');
  });

  test('a bare date wakes at 08:00 Pacific', () => {
    expect(validatePark({ kind: 'until_date', until: '2099-10-05', reason: 'x' }, { now: new Date('2099-09-30T00:00:00Z') }).until.toISOString()).toBe('2099-10-05T15:00:00.000Z');
  });

  // QA 10-26 #2: 08:00 on the clock of the zone it wakes in (IANA, not offsets).
  test('a bare date wakes at 08:00 in the given zone', () => {
    const now = new Date('2026-10-26T00:00:00Z');
    expect(validatePark({ kind: 'until_date', until: '2026-11-16', reason: 'x' }, { now, timeZone: 'America/Toronto' }).until.toISOString()).toBe('2026-11-16T13:00:00.000Z');
    expect(validatePark({ kind: 'until_date', until: '2026-10-28', reason: 'x' }, { now, timeZone: 'America/Halifax' }).until.toISOString()).toBe('2026-10-28T11:00:00.000Z');
    // A full timestamp is kept as given, whatever the zone.
    expect(validatePark({ kind: 'until_date', until: '2026-11-16T17:30:00.000Z', reason: 'x' }, { now, timeZone: 'America/Toronto' }).until.toISOString()).toBe('2026-11-16T17:30:00.000Z');
    // An unknown zone falls back to Vancouver instead of failing.
    expect(wakeInstant('2026-10-28', 'Not/AZone').toISOString()).toBe('2026-10-28T15:00:00.000Z');
  });
});

describe('resolveWakeZone', () => {
  test('assignee first, then the requester, then the workspace, then Vancouver', () => {
    expect(resolveWakeZone({ assignedTech: { name: 'Otto Ottawa', timezone: 'America/Toronto' } }, { requesterTimeZone: 'America/Edmonton' }))
      .toEqual({ timeZone: 'America/Toronto', label: 'Toronto time', source: 'assignee', who: 'Otto Ottawa' });
    expect(resolveWakeZone({ assignedTech: null }, { requesterTimeZone: 'America/Edmonton', workspaceTimeZone: 'America/Vancouver' }))
      .toMatchObject({ timeZone: 'America/Edmonton', source: 'requester' });
    expect(resolveWakeZone({ assignedTech: null }, { workspaceTimeZone: 'America/Halifax' })).toMatchObject({ timeZone: 'America/Halifax', source: 'workspace' });
    expect(resolveWakeZone({}, {})).toMatchObject({ timeZone: 'America/Vancouver', label: 'Vancouver time', source: 'workspace' });
    // A bad stored zone is skipped, not trusted.
    expect(resolveWakeZone({ assignedTech: { timezone: 'Eastern Time (US & Canada)' } }, {})).toMatchObject({ source: 'workspace' });
  });
});

describe('park / unpark', () => {
  test('parking sets Pending through the normal path (marked as the park\'s own), then records the park', async () => {
    const out = await parks.park(45000, 1, { kind: 'until_date', until: inDays(12), reason: 'Transfer effective Oct 5' }, { name: 'Andrii' });
    expect(changeStatus).toHaveBeenCalledWith(45000, 1, 'Pending', expect.objectContaining({ _parkChange: true, name: 'Andrii' }), {});
    expect(tx.ticketPark.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'until_date', reason: 'Transfer effective Oct 5', statusBefore: 'Open', parkedBy: 'Andrii' }) });
    expect(tx.ticket.update).toHaveBeenCalledWith({ where: { id: 45000 }, data: expect.objectContaining({ parkKind: 'until_date' }) });
    expect(out.extended).toBe(false);
    expect(activityCreate).toHaveBeenCalledWith(expect.objectContaining({ activityType: 'ticket_parked' }));
  });

  test('a day park wakes at 08:00 on the assignee\'s clock and says which zone', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, assignedTech: { id: 12, name: 'Otto Ottawa', email: 'otto@x.io', timezone: 'America/Toronto' } });
    const day = inDays(12).toISOString().slice(0, 10);
    const out = await parks.park(45000, 1, { kind: 'until_date', until: day, reason: 'Back from leave' }, { name: 'Otto' });
    const until = tx.ticketPark.create.mock.calls[0][0].data.until;
    const torontoClock = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit' }).format(until);
    expect(torontoClock).toBe(`${day}, 08:00`);
    expect(out.wakeZone).toMatchObject({ timeZone: 'America/Toronto', source: 'assignee' });
  });

  test('no assignee and no requester location: the workspace zone', async () => {
    prismaMock.workspace.findUnique = jest.fn().mockResolvedValue({ defaultTimezone: 'America/Edmonton' });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, assignedTechId: null, assignedTech: null });
    const out = await parks.park(45000, 1, { kind: 'until_date', until: inDays(5).toISOString().slice(0, 10), reason: 'x' }, { name: 'Otto' });
    expect(out.wakeZone).toMatchObject({ timeZone: 'America/Edmonton', source: 'workspace' });
    delete prismaMock.workspace.findUnique;
  });

  test('FreshService tickets are parked through the FS write-back (Pending = 3 there)', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, origin: 'freshservice' });
    await parks.park(45000, 1, { kind: 'eta', until: inDays(30), reason: 'DarkTrace ETA Oct 31' }, { name: 'Anton' });
    expect(updateFsTicket).toHaveBeenCalledWith(45000, 1, { status: 'Pending' }, expect.objectContaining({ _parkChange: true }));
    expect(changeStatus).not.toHaveBeenCalled();
  });

  test('parking again ends the active park as extended and keeps the first status-before', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, status: 'Pending', parkedUntil: inDays(3) });
    prismaMock.ticketPark.findFirst.mockResolvedValue({ id: 5, statusBefore: 'Open', until: inDays(3) });
    const out = await parks.park(45000, 1, { kind: 'until_date', until: inDays(20), reason: 'Moved to Oct 20' }, { name: 'Andrii' });
    expect(tx.ticketPark.update).toHaveBeenCalledWith({ where: { id: 5 }, data: expect.objectContaining({ endReason: 'extended' }) });
    expect(tx.ticketPark.create).toHaveBeenCalledWith({ data: expect.objectContaining({ statusBefore: 'Open' }) });
    expect(changeStatus).not.toHaveBeenCalled(); // already Pending
    expect(out.extended).toBe(true);
  });

  test('closed or deleted tickets cannot be parked', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, status: 'Closed' });
    await expect(parks.park(45000, 1, { kind: 'until_date', until: inDays(3), reason: 'x' }, {})).rejects.toThrow(/reopen it first/);
  });

  test('Unpark (the button) ends the park and reopens the ticket', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, status: 'Pending', parkedUntil: inDays(3) });
    prismaMock.ticketPark.findFirst.mockResolvedValue({ id: 5, kind: 'until_date', statusBefore: 'Open', until: inDays(3) });
    prismaMock.ticketPark.updateMany.mockResolvedValue({ count: 1 });
    const out = await parks.unpark(45000, 1, { reason: 'unparked', reopen: true }, { name: 'Andrii' });
    expect(out).toEqual({ unparked: true, reason: 'unparked' });
    expect(prismaMock.ticket.update).toHaveBeenCalledWith({ where: { id: 45000 }, data: { parkedUntil: null, parkKind: null } });
    expect(changeStatus).toHaveBeenCalledWith(45000, 1, 'Open', expect.objectContaining({ _parkChange: true }), {});
  });

  // QA 12-18 #6 (review round 1): the board's Parked → Pending drop (keepStatus).
  test('keepStatus (reopen: false, wake: true): the park ends, the status stays, the family still wakes', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, status: 'Pending', parkedUntil: inDays(3) });
    prismaMock.ticketPark.findFirst.mockResolvedValue({ id: 5, kind: 'until_date', statusBefore: 'Open', until: inDays(3) });
    prismaMock.ticketPark.updateMany.mockResolvedValue({ count: 1 });
    const awake = jest.spyOn(parks, '_familyAwake').mockResolvedValue();
    const out = await parks.unpark(45000, 1, { reason: 'unparked', reopen: false, wake: true }, { name: 'Sam Rivera' });
    expect(out).toEqual({ unparked: true, reason: 'unparked' });
    expect(changeStatus).not.toHaveBeenCalled();
    expect(awake).toHaveBeenCalledWith(expect.objectContaining({ id: 45000 }), 'unparked');
    awake.mockRestore();
  });

  test('an automatic end (a status change) neither reopens nor wakes the family', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, status: 'Pending', parkedUntil: inDays(3) });
    prismaMock.ticketPark.findFirst.mockResolvedValue({ id: 5, kind: 'until_date', statusBefore: 'Open', until: inDays(3) });
    prismaMock.ticketPark.updateMany.mockResolvedValue({ count: 1 });
    const awake = jest.spyOn(parks, '_familyAwake').mockResolvedValue();
    await parks.unpark(45000, 1, { reason: 'status_changed', reopen: false }, { name: 'Ticket Pulse' });
    expect(awake).not.toHaveBeenCalled();
    awake.mockRestore();
  });
});

describe('hooks', () => {
  test('the park\'s own status changes never end it; anyone else\'s do', async () => {
    prismaMock.ticketPark.findFirst.mockResolvedValue({ id: 5, kind: 'until_date', until: inDays(3) });
    await expect(parks.afterStatusChange(45000, 1, { newStatus: 'Pending', actor: parkActor({ name: 'x' }) })).resolves.toEqual({ unparked: false });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, status: 'Open', parkedUntil: inDays(3) });
    prismaMock.ticketPark.updateMany.mockResolvedValue({ count: 1 });
    const out = await parks.afterStatusChange(45000, 1, { newStatus: 'Resolved', actor: { name: 'Gaby' } });
    expect(out).toEqual({ unparked: true, reason: 'closed' });
    expect(changeStatus).not.toHaveBeenCalled(); // the new status stands
  });

  test('a requester reply wakes the ticket early (back to Open)', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, status: 'Pending', parkedUntil: inDays(3) });
    prismaMock.ticketPark.findFirst.mockResolvedValue({ id: 5, kind: 'waiting_on', statusBefore: 'Open', until: inDays(3) });
    prismaMock.ticketPark.updateMany.mockResolvedValue({ count: 1 });
    const out = await parks.afterRequesterReply(45000, 1);
    expect(out.reason).toBe('requester_replied');
    expect(changeStatus).toHaveBeenCalledWith(45000, 1, 'Open', expect.anything(), {});
  });
});

describe('sweep', () => {
  test('a due park is claimed once, reopens the ticket, moves a TP ticket\'s due date out by the parked time, and tells the assignee', async () => {
    const parkedAt = new Date(Date.now() - 5 * 86400e3);
    prismaMock.ticketPark.findMany
      .mockResolvedValueOnce([{ id: 9, ticketId: 45000, workspaceId: 1, kind: 'until_date', until: new Date(), parkedAt, parkedBy: 'Andrii', reason: 'Transfer effective Oct 5', statusBefore: 'Open' }])
      .mockResolvedValueOnce([]);
    prismaMock.ticketPark.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, status: 'Pending', parkedUntil: new Date() });
    const out = await parks.sweep();
    expect(out.woke).toBe(1);
    expect(changeStatus).toHaveBeenCalledWith(45000, 1, 'Open', expect.objectContaining({ _parkChange: true }), {});
    const dueCall = prismaMock.ticket.update.mock.calls.find(([arg]) => arg.data.dueBy);
    expect(dueCall[0].data.dueBy.getTime() - TP_TICKET.dueBy.getTime()).toBeGreaterThanOrEqual(5 * 86400e3 - 1000);
    expect(loggerWarn).not.toHaveBeenCalled();
    expect(sendTransactionalEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'andrii@bgcengineering.ca', label: 'park wake' }));
  });

  test('9 Nov 2026: the shift is written to the activity log', async () => {
    const parkedAt = new Date(Date.now() - 5 * 86400e3);
    prismaMock.ticketPark.findMany
      .mockResolvedValueOnce([{ id: 9, ticketId: 45000, workspaceId: 1, kind: 'until_date', until: new Date(), parkedAt, parkedBy: 'Andrii', reason: 'Waiting on a part', statusBefore: 'Open' }])
      .mockResolvedValueOnce([]);
    prismaMock.ticketPark.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, dueBySetBy: 'sla', status: 'Pending', parkedUntil: new Date() });
    await parks.sweep();
    const logged = activityCreate.mock.calls.map(([a]) => a).find((a) => a.activityType === 'due_changed');
    expect(logged.details.changes.dueBy.from).toBe(TP_TICKET.dueBy.toISOString());
    expect(new Date(logged.details.changes.dueBy.to).getTime() - TP_TICKET.dueBy.getTime()).toBeGreaterThanOrEqual(5 * 86400e3 - 1000);
  });

  test('9 Nov 2026: a fixed due date (set by a person or an HR notice) stays put on wake', async () => {
    const parkedAt = new Date(Date.now() - 7 * 86400e3);
    prismaMock.ticketPark.findMany
      .mockResolvedValueOnce([{ id: 9, ticketId: 45000, workspaceId: 1, kind: 'until_date', until: new Date(), parkedAt, parkedBy: 'Ticket Pulse (HR notice)', reason: 'Transfer effective Nov 2', statusBefore: 'Open' }])
      .mockResolvedValueOnce([]);
    prismaMock.ticketPark.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, dueBySetBy: 'manual', status: 'Pending', parkedUntil: new Date() });
    const out = await parks.sweep();
    expect(out.woke).toBe(1);
    expect(prismaMock.ticket.update.mock.calls.find(([arg]) => arg.data.dueBy)).toBeUndefined();
    expect(activityCreate.mock.calls.map(([a]) => a.activityType)).not.toContain('due_changed');
    expect(changeStatus).toHaveBeenCalledWith(45000, 1, 'Open', expect.objectContaining({ _parkChange: true }), {});
  });

  test('a park lost to another instance is not woken twice', async () => {
    prismaMock.ticketPark.findMany.mockResolvedValueOnce([{ id: 9, ticketId: 45000, workspaceId: 1 }]).mockResolvedValueOnce([]);
    prismaMock.ticketPark.updateMany.mockResolvedValue({ count: 0 });
    const out = await parks.sweep();
    expect(out.woke).toBe(0);
    expect(changeStatus).not.toHaveBeenCalled();
  });

  test('safety net: a parked ticket moved off Pending by anything (sync, workflow) loses its park', async () => {
    prismaMock.ticketPark.findMany.mockResolvedValue([]);
    prismaMock.ticket.findMany.mockResolvedValueOnce([{ id: 45000, workspaceId: 1, status: 'Open' }]);
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, status: 'Open', parkedUntil: inDays(3) });
    prismaMock.ticketPark.findFirst.mockResolvedValue({ id: 5, kind: 'until_date', until: inDays(3) });
    prismaMock.ticketPark.updateMany.mockResolvedValue({ count: 1 });
    const out = await parks.sweep();
    expect(out.ended).toBe(1);
    expect(changeStatus).not.toHaveBeenCalled();
  });
});

describe('audit S1: park wakes never wait on Auto-help', () => {
  test('with an Auto-help drain stuck mid-flight, a due park still wakes at once and the sweep never calls the queue', async () => {
    intakeQueueMock.drain(); // the queue's own tick is busy with a slow model run
    const parkedAt = new Date(Date.now() - 2 * 86400e3);
    prismaMock.ticketPark.findMany
      .mockResolvedValueOnce([{ id: 9, ticketId: 45000, workspaceId: 1, kind: 'until_date', until: new Date(), parkedAt, parkedBy: 'Andrii', reason: 'Back Monday', statusBefore: 'Open' }])
      .mockResolvedValueOnce([]);
    prismaMock.ticketPark.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, status: 'Pending', parkedUntil: new Date() });
    const timeout = new Promise((_r, reject) => { const t = setTimeout(() => reject(new Error('sweep waited on Auto-help')), 2000); t.unref?.(); });
    const out = await Promise.race([parks.sweep(), timeout]);
    expect(out.woke).toBe(1);
    expect(changeStatus).toHaveBeenCalledWith(45000, 1, 'Open', expect.objectContaining({ _parkChange: true }), {});
    expect(intakeQueueMock.drain).toHaveBeenCalledTimes(1); // only the call above
    expect(intakeQueueMock.catchUp).not.toHaveBeenCalled();
    expect(intakeQueueMock.tick).not.toHaveBeenCalled();
  });
});

describe('audit nice-to-have 9: the reordered sweep with an HR park (behaviour unchanged)', () => {
  const HR_PARK = { id: 12, ticketId: 45000, workspaceId: 1, kind: 'until_date', until: new Date(Date.now() - 60e3), parkedAt: new Date(Date.now() - 5 * 86400e3), parkedBy: 'Ticket Pulse (HR notice)', reason: 'Leave until Oct 5', statusBefore: 'Open' };

  test('an HR park whose ticket a sync already reopened ends as a status change FIRST and is not woken again', async () => {
    prismaMock.ticket.findMany.mockResolvedValueOnce([{ id: 45000, workspaceId: 1, status: 'Open' }]);
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, status: 'Open', parkedUntil: HR_PARK.until, parkKind: 'until_date' });
    prismaMock.ticketPark.findFirst.mockResolvedValue({ ...HR_PARK });
    // The safety net's claim wins; the due loop then sees the park already ended.
    prismaMock.ticketPark.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
    prismaMock.ticketPark.findMany.mockResolvedValueOnce([{ ...HR_PARK }]).mockResolvedValueOnce([]);
    const out = await parks.sweep();
    expect(out).toMatchObject({ ended: 1, woke: 0 });
    const driftQuery = prismaMock.ticket.findMany.mock.invocationCallOrder[0];
    const dueQuery = prismaMock.ticketPark.findMany.mock.invocationCallOrder[0];
    expect(driftQuery).toBeLessThan(dueQuery);
    expect(prismaMock.ticketPark.updateMany.mock.calls[0][0].data).toMatchObject({ endReason: 'status_changed' });
    expect(changeStatus).not.toHaveBeenCalled();
    expect(sendTransactionalEmail).not.toHaveBeenCalled();
  });

  test('an HR park still Pending wakes as before: reopened, assignee told', async () => {
    prismaMock.ticketPark.findMany.mockResolvedValueOnce([{ ...HR_PARK }]).mockResolvedValueOnce([]);
    prismaMock.ticketPark.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...TP_TICKET, status: 'Pending', parkedUntil: HR_PARK.until, parkKind: 'until_date' });
    const out = await parks.sweep();
    expect(out).toMatchObject({ woke: 1, ended: 0 });
    expect(changeStatus).toHaveBeenCalledWith(45000, 1, 'Open', expect.objectContaining({ _parkChange: true }), {});
    expect(sendTransactionalEmail).toHaveBeenCalledWith(expect.objectContaining({ label: 'park wake' }));
  });
});
