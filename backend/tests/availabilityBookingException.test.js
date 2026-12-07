import { jest } from '@jest/globals';

/**
 * One-time exception (owner request, Dec 2026): an admin booking time for
 * someone else can mark it a one-time exception. It skips every rule, is
 * approved at once in the admin's name, and is left out of capacity and
 * per-person counts, so the office's places stay free for everyone else.
 * Invented people only (example.com).
 */

const prismaMock = {
  avRequest: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  avRequestEvent: { createMany: jest.fn(), count: jest.fn() },
  avLeaveType: { findUnique: jest.fn(), findMany: jest.fn() },
  avOffice: { findMany: jest.fn(), findUnique: jest.fn() },
  avPerson: { findMany: jest.fn(), findUnique: jest.fn(), create: jest.fn() },
  avApprovalGroupMember: { findMany: jest.fn() },
  technicianLeave: { deleteMany: jest.fn(), create: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  workspaceAccess: { findFirst: jest.fn(), findMany: jest.fn() },
  $transaction: jest.fn(async (fn) => fn(prismaMock)),
};
const vtMock = { pushApproved: jest.fn(), pushCancelled: jest.fn(), cancelledHereExternalIds: jest.fn() };
const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: loggerMock }));
jest.unstable_mockModule('../src/services/availability/vtWriteBack.js', () => ({ default: vtMock, isVtExternalId: (id) => String(id || '').startsWith('vt:') }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: { get: jest.fn(async () => 'root.admin@example.com') } }));
const teamsMock = { notify: jest.fn() };
jest.unstable_mockModule('../src/services/availability/availabilityTeams.js', () => ({ default: teamsMock }));

const { default: svc } = await import('../src/services/availability/availabilityService.js');
const { toDay } = await import('../src/services/availability/availabilityRules.js');
const { AuthorizationError, ValidationError } = await import('../src/utils/errors.js');

const WFH = { id: 3, key: 'wfh', name: 'Working from home', availability: 'WFH', unit: 'day', isActive: true, color: 'sky', visibility: 'public' };
const ADMIN = { email: 'sam.admin@example.com', name: 'Sam Admin' };
const PERSON = 'lee.park@example.com';
const D = '2099-12-23';
const shaped = (dates = [D]) => ({
  leaveType: WFH, startDate: toDay(dates[0]), endDate: toDay(dates[dates.length - 1]), dayPart: 'full', startMinute: null, endMinute: null,
  dates, days: dates.length, hours: dates.length * 8, note: null,
});
const EXC = { leaveTypeId: 3, startDate: D, exception: { reason: 'Fixed holiday stretch, agreed with the manager' } };

let spies = [];
const spy = (name, impl) => { const s = jest.spyOn(svc, name).mockImplementation(impl); spies.push(s); return s; };
afterEach(() => { spies.forEach((s) => s.mockRestore()); spies = []; });
beforeEach(() => { jest.clearAllMocks(); });

describe('booking a one-time exception', () => {
  let decideFor;
  let teams;
  beforeEach(() => {
    spy('ensurePerson', async (u) => ({ email: u.email, name: u.name || 'Lee Park', workdays: [1, 2, 3, 4, 5], dailyHours: 8, officeId: 1 }));
    spy('isAdmin', async (u) => u.email === ADMIN.email);
    spy('canManagePerson', async () => true);
    spy('canAdministerWorkspace', async (_u, ws) => Number(ws) === 1);
    spy('rosterFor', async () => new Set([PERSON]));
    spy('_shape', async () => shaped(['2099-12-21', '2099-12-22', '2099-12-23']));
    // The rules would refuse it ("this week and next" booking window).
    decideFor = spy('_decideFor', async () => ({ outcome: 'refused', reason: 'Working from home can be booked this week and next only', fired: [{ ruleId: 1, name: 'Booking window', outcome: 'refused' }] }));
    spy('getSettings', async () => ({ outlookEventsEnabled: false, autoRepliesEnabled: false, yearStartMonth: 1 }));
    spy('getRequest', async (id) => ({ id }));
    spy('project', async () => ({ written: 3 }));
    teams = spy('_teamsSubmitted', async () => {});
    prismaMock.avRequest.findFirst.mockResolvedValue(null);
    prismaMock.avRequest.create.mockImplementation(async ({ data }) => ({ id: 9101, ...data }));
  });

  test('an admin booking for someone skips the rules and is approved in their name', async () => {
    await svc.submit(ADMIN, EXC, { onBehalfOf: PERSON, workspaceId: 1 });
    expect(decideFor).not.toHaveBeenCalled();
    const data = prismaMock.avRequest.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      email: PERSON,
      status: 'approved',
      decidedBy: ADMIN.email,
      createdBy: ADMIN.email,
      decision: { outcome: 'exception', reason: EXC.exception.reason, fired: [], exception: true, by: ADMIN.email, byName: 'Sam Admin' },
    });
    expect(data.decidedAt).toBeInstanceOf(Date);
    expect(data.events.create).toEqual([
      expect.objectContaining({ kind: 'created', actor: ADMIN.email }),
      { kind: 'exception_approved', actor: ADMIN.email, details: { reason: EXC.exception.reason } },
    ]);
    // Projected and written back as an approved booking; the person is told, no approver is.
    expect(svc.project).toHaveBeenCalledWith(expect.objectContaining({ id: 9101, status: 'approved' }));
    expect(vtMock.pushApproved).toHaveBeenCalledWith(9101);
    expect(teams).toHaveBeenCalledWith(expect.objectContaining({ id: 9101 }), WFH, expect.objectContaining({ email: PERSON }), ADMIN, []);
  });

  test('the reason is trimmed and must be 3 to 500 characters', async () => {
    for (const reason of [undefined, '', '  a ', 'x'.repeat(501)]) {
      await expect(svc.submit(ADMIN, { ...EXC, exception: { reason } }, { onBehalfOf: PERSON, workspaceId: 1 })).rejects.toBeInstanceOf(ValidationError);
    }
    await expect(svc.submit(ADMIN, { ...EXC, exception: true }, { onBehalfOf: PERSON, workspaceId: 1 })).rejects.toThrow('one-time exception');
    expect(prismaMock.avRequest.create).not.toHaveBeenCalled();
    await svc.submit(ADMIN, { ...EXC, exception: { reason: '  Holidays  ' } }, { onBehalfOf: PERSON, workspaceId: 1 });
    expect(prismaMock.avRequest.create.mock.calls[0][0].data.decision.reason).toBe('Holidays');
  });

  test('only on behalf: an admin booking their own time cannot mark it an exception', async () => {
    await expect(svc.submit(ADMIN, EXC)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(svc.submit(ADMIN, EXC, { onBehalfOf: ADMIN.email })).rejects.toBeInstanceOf(AuthorizationError);
    expect(prismaMock.avRequest.create).not.toHaveBeenCalled();
  });

  test('a non-admin is refused, even naming someone else', async () => {
    const someone = { email: 'kim.ng@example.com', name: 'Kim Ng' };
    await expect(svc.submit(someone, EXC)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(svc.submit(someone, EXC, { onBehalfOf: PERSON, workspaceId: 1 })).rejects.toBeInstanceOf(AuthorizationError);
    expect(prismaMock.avRequest.create).not.toHaveBeenCalled();
  });

  test('an admin who does not manage the person is refused', async () => {
    spy('canManagePerson', async () => false);
    await expect(svc.submit(ADMIN, EXC, { onBehalfOf: PERSON, workspaceId: 1 })).rejects.toBeInstanceOf(AuthorizationError);
    expect(prismaMock.avRequest.create).not.toHaveBeenCalled();
  });

  test('the overlap check still applies', async () => {
    prismaMock.avRequest.findFirst.mockResolvedValue({ id: 77 });
    // Booking for someone, the message names them.
    await expect(svc.submit(ADMIN, EXC, { onBehalfOf: PERSON, workspaceId: 1 })).rejects.toThrow('Lee Park already has a request of this type');
    expect(prismaMock.avRequest.create).not.toHaveBeenCalled();
  });

  test('without the exception, the same booking is still judged by the rules', async () => {
    await expect(svc.submit(ADMIN, { leaveTypeId: 3, startDate: D, exception: false }, { onBehalfOf: PERSON, workspaceId: 1 })).rejects.toThrow('this week and next');
    expect(decideFor).toHaveBeenCalled();
  });

  test('only an admin of the workspace on screen, for someone on its active roster', async () => {
    // Another workspace on screen (or none): refused.
    await expect(svc.submit(ADMIN, EXC, { onBehalfOf: PERSON, workspaceId: 2 })).rejects.toThrow('booked from that workspace');
    await expect(svc.submit(ADMIN, EXC, { onBehalfOf: PERSON })).rejects.toBeInstanceOf(AuthorizationError);
    // Someone the admin may manage but who is not on that workspace's active roster: refused.
    svc.rosterFor.mockImplementation(async () => new Set(['kim.ng@example.com']));
    await expect(svc.submit(ADMIN, EXC, { onBehalfOf: PERSON, workspaceId: 1 })).rejects.toBeInstanceOf(AuthorizationError);
    expect(prismaMock.avRequest.create).not.toHaveBeenCalled();
  });

  test('on behalf, the Outlook event and the automatic reply are never set (the person\'s own choices)', async () => {
    svc.getSettings.mockImplementation(async () => ({ outlookEventsEnabled: true, autoRepliesEnabled: true, yearStartMonth: 1 }));
    await svc.submit(ADMIN, { ...EXC, wantsOutlookEvent: true, wantsAutoReply: true }, { onBehalfOf: PERSON, workspaceId: 1 });
    expect(prismaMock.avRequest.create.mock.calls[0][0].data).toMatchObject({ wantsOutlookEvent: false, wantsAutoReply: false });
    decideFor.mockImplementation(async () => ({ outcome: 'approved', reason: null, fired: [] }));
    await svc.submit(ADMIN, { leaveTypeId: 3, startDate: D, wantsOutlookEvent: true, wantsAutoReply: true }, { onBehalfOf: PERSON, workspaceId: 1 });
    expect(prismaMock.avRequest.create.mock.calls[1][0].data).toMatchObject({ wantsOutlookEvent: false, wantsAutoReply: false });
  });

  test('the dry run of an exception gives the real balance left when the type tracks one', async () => {
    svc._shape.mockImplementation(async () => ({ ...shaped([D]), leaveType: { ...WFH, id: 1, name: 'Vacation', tracksBalance: true } }));
    const balance = spy('_balanceFor', async () => ({ remaining: 4 }));
    const out = await svc.preview(ADMIN, { ...EXC, onBehalfOf: PERSON }, { workspaceId: 1 });
    expect(out).toMatchObject({ outcome: 'exception', remaining: 4 });
    expect(balance.mock.calls[0][0]).toMatchObject({ email: PERSON });
  });

  test('the dry run for an exception says so (no rules), for that person', async () => {
    const out = await svc.preview(ADMIN, { ...EXC, onBehalfOf: PERSON }, { workspaceId: 1 });
    expect(out).toMatchObject({ outcome: 'exception', fired: [], days: 3, remaining: null });
    expect(decideFor).not.toHaveBeenCalled();
    await expect(svc.preview(ADMIN, EXC, { workspaceId: 1 })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(svc.preview(ADMIN, { ...EXC, onBehalfOf: PERSON }, { workspaceId: 2 })).rejects.toBeInstanceOf(AuthorizationError);
    // An ordinary dry run on behalf runs the rules for the person, not the admin.
    await expect(svc.preview(ADMIN, { leaveTypeId: 3, startDate: D, onBehalfOf: PERSON })).resolves.toMatchObject({ outcome: 'refused' });
    expect(decideFor.mock.calls[0][0]).toMatchObject({ email: PERSON });
  });
});

describe('who an admin may manage (review, Dec 2026)', () => {
  // A workspace admin of #1 whose session role says "admin" (the selected workspace's role).
  const WS_ADMIN = { email: 'sam.admin@example.com', role: 'admin' };
  beforeEach(() => {
    prismaMock.workspaceAccess.findMany.mockImplementation(async ({ where }) => (where.email === WS_ADMIN.email && where.role === 'admin' ? [{ workspaceId: 1 }] : []));
    prismaMock.workspaceAccess.findFirst.mockResolvedValue(null);
    prismaMock.technician.findFirst.mockResolvedValue(null);
  });

  test('an active agent of a workspace they administer: yes', async () => {
    prismaMock.technician.findFirst.mockImplementation(async ({ where }) => (where.isActive === true ? { id: 7 } : null));
    expect(await svc.canManagePerson(WS_ADMIN, PERSON)).toBe(true);
    expect(prismaMock.technician.findFirst.mock.calls[0][0].where).toMatchObject({ workspaceId: { in: [1] }, isActive: true });
  });

  test('an inactive (assignable-only) agent row: no, and booking for them is a 403', async () => {
    // The only row is inactive, so a lookup for active rows finds nothing.
    prismaMock.technician.findFirst.mockImplementation(async ({ where }) => (where.isActive === true ? null : { id: 8 }));
    expect(await svc.canManagePerson(WS_ADMIN, PERSON)).toBe(false);
    spy('isAdmin', async () => true);
    await expect(svc.submit(WS_ADMIN, { leaveTypeId: 3, startDate: D }, { onBehalfOf: PERSON, workspaceId: 1 })).rejects.toMatchObject({ statusCode: 403 });
  });

  test('a viewer-only access row: no; an admin access row: yes', async () => {
    prismaMock.workspaceAccess.findFirst.mockImplementation(async ({ where }) => (where.role === 'admin' ? null : { id: 3 }));
    expect(await svc.canManagePerson(WS_ADMIN, 'viewer.only@example.com')).toBe(false);
    expect(prismaMock.workspaceAccess.findFirst.mock.calls[0][0].where).toMatchObject({ role: 'admin' });
    prismaMock.workspaceAccess.findFirst.mockResolvedValue({ id: 4 });
    expect(await svc.canManagePerson(WS_ADMIN, 'other.admin@example.com')).toBe(true);
  });

  test('a session role of admin with only viewer access manages no one', async () => {
    const viewer = { email: 'vic.viewer@example.com', role: 'admin' };
    prismaMock.technician.findFirst.mockResolvedValue({ id: 7 });
    expect(await svc.canManagePerson(viewer, PERSON)).toBe(false);
    spy('isAdmin', async () => true);
    await expect(svc.submit(viewer, { leaveTypeId: 3, startDate: D }, { onBehalfOf: PERSON, workspaceId: 1 })).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe('request history shows other people only to their workspace admin or approver', () => {
  const VIEWER = { email: 'vic.viewer@example.com', name: 'Vic Viewer' };
  const exceptionRow = {
    id: 9101, email: PERSON, leaveTypeId: 3, startDate: toDay(D), endDate: toDay(D), dayPart: 'full', days: 1, hours: 8, status: 'approved', source: 'app',
    decision: { outcome: 'exception', exception: true, reason: 'Holidays', by: ADMIN.email }, events: [],
  };
  beforeEach(() => {
    spy('assertAdmin', async () => {});
    spy('rosterFor', async () => new Set([PERSON, 'kim.ng@example.com', VIEWER.email]));
    prismaMock.avRequest.findMany.mockImplementation(async ({ where }) => (where.email.in.includes(PERSON) ? [exceptionRow] : []));
    prismaMock.avPerson.findMany.mockResolvedValue([]);
  });

  test('the workspace admin sees everyone, the exception reason included', async () => {
    spy('canAdministerWorkspace', async () => true);
    const out = await svc.requestHistory(ADMIN, { workspaceId: 1 });
    expect(prismaMock.avRequest.findMany.mock.calls[0][0].where.email.in).toEqual([PERSON, 'kim.ng@example.com', VIEWER.email]);
    expect(out.requests[0].decision).toMatchObject({ exception: true, reason: 'Holidays' });
  });

  test('an admin elsewhere who is only a member here sees just themselves and the people they approve', async () => {
    spy('canAdministerWorkspace', async () => false);
    spy('canManagePerson', async () => false);
    spy('approversFor', async (e) => (e === 'kim.ng@example.com' ? [VIEWER.email] : ['robin.vale@example.com']));
    const out = await svc.requestHistory(VIEWER, { workspaceId: 1 });
    expect(prismaMock.avRequest.findMany.mock.calls[0][0].where.email.in).toEqual(['kim.ng@example.com', VIEWER.email]);
    expect(out.requests).toEqual([]);
    // Asking for Lee by name: refused.
    await expect(svc.requestHistory(VIEWER, { email: PERSON, workspaceId: 1 })).rejects.toBeInstanceOf(AuthorizationError);
  });

  test('their approver may look one person up', async () => {
    spy('canManagePerson', async () => false);
    spy('approversFor', async () => [VIEWER.email]);
    const out = await svc.requestHistory(VIEWER, { email: PERSON, workspaceId: 1 });
    expect(out.requests.map((r) => r.id)).toEqual([9101]);
  });
});

describe('the person is told as for any approved booking (Teams), and no approver is', () => {
  test('one "Booked" notice to the person with who booked it and the exception; no approval notice', async () => {
    teamsMock.notify.mockResolvedValue(undefined);
    const request = {
      id: 9101, email: PERSON, leaveTypeId: 3, status: 'approved', startDate: toDay(D), endDate: toDay(D), dayPart: 'full', days: 1, hours: 8,
      decision: { outcome: 'exception', exception: true, reason: 'Holidays', by: ADMIN.email, byName: 'Sam Admin' },
    };
    await svc._teamsSubmitted(request, WFH, { email: PERSON, name: 'Lee Park' }, ADMIN, []);
    expect(teamsMock.notify).toHaveBeenCalledTimes(1);
    const [to, kind, notice] = teamsMock.notify.mock.calls[0];
    expect(to).toBe(PERSON);
    expect(kind).toBe('av_submitted');
    expect(notice.title).toBe('Booked: Working from home');
    expect(notice.lines).toEqual(expect.arrayContaining(['Booked for you by Sam Admin.', 'One-time exception: Holidays']));
  });
});

describe('an exception is approved: changing it means cancel and book again', () => {
  test('PATCH is refused', async () => {
    prismaMock.avRequest.findUnique.mockResolvedValue({
      id: 9101, email: PERSON, status: 'approved', source: 'app', leaveTypeId: 3, decision: { outcome: 'exception', exception: true, reason: 'Holidays' },
    });
    spy('canManagePerson', async () => true);
    await expect(svc.updateRequest(9101, { email: PERSON }, { leaveTypeId: 3, startDate: D })).rejects.toThrow('already approved. Cancel it and book again');
    expect(prismaMock.avRequest.updateMany).not.toHaveBeenCalled();
  });
});

describe('counts leave exceptions out', () => {
  const exceptionRow = (email, day) => ({ email, startDate: toDay(day), endDate: toDay(day), dayPart: 'full', days: 1, decision: { outcome: 'exception', exception: true } });
  const ordinary = (email, day) => ({ email, startDate: toDay(day), endDate: toDay(day), dayPart: 'full', days: 1, decision: { outcome: 'approved' } });

  test('capacity: an exception does not take one of the office places', async () => {
    spy('_scopeEmails', async () => null);
    prismaMock.avRequest.findMany.mockResolvedValue([
      exceptionRow(PERSON, D),
      ordinary('a@example.com', D),
      ordinary('b@example.com', D),
      { ...ordinary('c@example.com', D), decision: null },
    ]);
    const rule = { id: 5, leaveTypeIds: [3], condition: { kind: 'capacity', scope: 'office', window: 'day', max: 3 } };
    const out = await svc._capacityWindows(rule, { email: 'kim.ng@example.com', officeId: 1 }, shaped([D]));
    expect(out).toEqual([{ window: D, others: 3 }]);
    expect(prismaMock.avRequest.findMany.mock.calls[0][0].select).toMatchObject({ decision: true });
  });

  test("own usage: the person's exception does not use up their weekly allowance", async () => {
    spy('_holidays', async () => []);
    prismaMock.avRequest.findMany.mockResolvedValue([exceptionRow(PERSON, '2099-12-21'), exceptionRow(PERSON, '2099-12-22')]);
    const rule = { id: 6, leaveTypeIds: [3], condition: { kind: 'per_person', window: 'week', max: 1 } };
    const person = { email: PERSON, workdays: [1, 2, 3, 4, 5] };
    const out = await svc._ownUsage(rule, person, shaped([D]));
    expect(out).toEqual([{ window: '2099-12-21', used: 0, adding: 1 }]);
    prismaMock.avRequest.findMany.mockResolvedValue([exceptionRow(PERSON, '2099-12-21'), ordinary(PERSON, '2099-12-22')]);
    expect(await svc._ownUsage(rule, person, shaped([D]))).toEqual([{ window: '2099-12-21', used: 1, adding: 1 }]);
  });
});

describe('the calendar shows it as an ordinary booking, marked for admins', () => {
  beforeEach(() => {
    spy('rosterFor', async () => new Set([PERSON]));
    spy('_holidayNames', async () => ({}));
    spy('approversFor', async () => []);
    prismaMock.avPerson.findMany.mockResolvedValue([{ email: PERSON, name: 'Lee Park', officeId: 1 }]);
    prismaMock.avLeaveType.findMany.mockResolvedValue([WFH]);
    prismaMock.avRequest.findMany.mockResolvedValue([{
      id: 9101, email: PERSON, leaveTypeId: 3, startDate: toDay(D), endDate: toDay(D), dayPart: 'full', status: 'approved', days: 1, source: 'app',
      decision: { outcome: 'exception', exception: true, reason: 'Holidays' },
    }]);
  });

  test('admins see the exception, who approved it and why; others see a plain WFH day', async () => {
    const privileged = spy('_privilegedIn', async () => true);
    const admin = await svc.calendar(ADMIN, { from: D, to: D, workspaceId: 1 });
    expect(admin.entries[0]).toMatchObject({
      id: 9101, label: 'Working from home', status: 'approved', exception: true, exceptionReason: 'Holidays', exceptionBy: null, exceptionByName: null,
    });
    privileged.mockImplementation(async () => false);
    const other = await svc.calendar({ email: 'kim.ng@example.com' }, { from: D, to: D, workspaceId: 1 });
    expect(other.entries[0]).toMatchObject({ label: 'Working from home', status: 'approved' });
    expect(other.entries[0]).not.toHaveProperty('exception');
    expect(other.entries[0]).not.toHaveProperty('exceptionReason');
  });
});
