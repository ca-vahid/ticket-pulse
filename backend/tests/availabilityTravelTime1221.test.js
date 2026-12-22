import { jest } from '@jest/globals';

/**
 * QA 12-21 #5: site-visit travel time. A site visit can carry "getting there"
 * (leave at, travel for) on its first day and "coming back" on its last. The
 * travel windows are written as part-day "Travel" rows, so assignment and
 * urgent response treat them like a part-day leave: away while travelling,
 * at work on site. Invented people and places only (example.com).
 */

const prismaMock = {
  avRequest: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  avRequestEvent: { createMany: jest.fn(), count: jest.fn() },
  avLeaveType: { findUnique: jest.fn(), findMany: jest.fn() },
  avOffice: { findMany: jest.fn(), findUnique: jest.fn() },
  avPerson: { findMany: jest.fn(), findUnique: jest.fn(), create: jest.fn() },
  technicianLeave: { deleteMany: jest.fn(), create: jest.fn() },
  workspace: { findMany: jest.fn().mockResolvedValue([{ id: 1, defaultTimezone: 'America/Vancouver' }]) },
  technician: { findMany: jest.fn().mockResolvedValue([]) },
  $transaction: jest.fn(async (fn) => fn(prismaMock)),
};
const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: loggerMock }));
jest.unstable_mockModule('../src/services/availability/vtWriteBack.js', () => ({ default: { pushApproved: jest.fn(), pushCancelled: jest.fn() }, isVtExternalId: () => false }));
jest.unstable_mockModule('../src/services/availability/availabilityTeams.js', () => ({ default: { notify: jest.fn() } }));

const { default: svc, serializeRequest } = await import('../src/services/availability/availabilityService.js');
const site = await import('../src/services/availability/siteVisit.js');
const { toDay } = await import('../src/services/availability/availabilityRules.js');
const { atWork } = await import('../src/services/urgentResponse/rules.js');
const { onLeaveAt } = await import('../src/services/assignmentShares/rules.js');
const { fromZonedTime } = await import('date-fns-tz');

const SITE = { id: 4, key: 'site_visit', name: 'Site visit', availability: 'ONSITE', unit: 'day', isActive: true, color: 'amber', visibility: 'public' };
const WFH = { id: 3, key: 'wfh', name: 'Working from home', availability: 'WFH', unit: 'day', isActive: true, color: 'sky', visibility: 'public' };
const VACATION = { id: 1, key: 'vacation', name: 'Vacation', availability: 'OFF', unit: 'day', isActive: true, color: 'emerald', visibility: 'public' };
const OFFICES = [{ id: 1, name: 'Vancouver', timezone: 'America/Vancouver', isActive: true }, { id: 2, name: 'Kelowna', timezone: 'America/Vancouver', isActive: true }];
const ME = { email: 'ari.stone@example.com', name: 'Ari Stone' };
const BC = 'America/Vancouver';
const TECH = { id: 11, name: 'Ari Stone', timezone: BC, workStartTime: '08:00', workEndTime: '17:00' };
// Wed 2 Dec 2099 (one day); Tue 1 – Thu 3 Dec 2099 (a range).
const D = '2099-12-02';
const TRAVEL = { travelOutStartMinute: 8 * 60, travelOutMinutes: 90, travelBackStartMinute: 15 * 60 + 30, travelBackMinutes: 90 };

let spies = [];
const spy = (name, impl) => { const s = jest.spyOn(svc, name).mockImplementation(impl); spies.push(s); return s; };
afterEach(() => { spies.forEach((s) => s.mockRestore()); spies = []; });
beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.avOffice.findMany.mockResolvedValue(OFFICES);
  prismaMock.avOffice.findUnique.mockImplementation(async ({ where }) => OFFICES.find((o) => o.id === where.id) || null);
});

describe('the travel fields', () => {
  const ask = (input, type = SITE) => site.travelFieldsFor({ leaveType: type, input: { startDate: D, endDate: D, ...input } });

  test('getting there and coming back, in local minutes', () => {
    expect(ask(TRAVEL)).toEqual(TRAVEL);
    expect(ask({ travelOutStartMinute: 480, travelOutMinutes: 60 })).toEqual({ travelOutStartMinute: 480, travelOutMinutes: 60, travelBackStartMinute: null, travelBackMinutes: null });
    expect(ask({})).toEqual({ travelOutStartMinute: null, travelOutMinutes: null, travelBackStartMinute: null, travelBackMinutes: null });
  });

  test('wrong legs are refused in plain words', () => {
    expect(() => ask({ travelOutStartMinute: 480, travelOutMinutes: 0 })).toThrow('Travel there takes 5 minutes to 12 hours');
    expect(() => ask({ travelOutStartMinute: 1500, travelOutMinutes: 60 })).toThrow('Pick when you leave for the site');
    expect(() => ask({ travelBackStartMinute: 23 * 60, travelBackMinutes: 120 })).toThrow('Travel back has to end by midnight');
    // One day: coming back starts after getting there ends.
    expect(() => ask({ travelOutStartMinute: 480, travelOutMinutes: 120, travelBackStartMinute: 540, travelBackMinutes: 60 })).toThrow('Coming back starts after getting there ends');
    // On a range the legs are on different days, so any times are fine.
    expect(ask({ travelOutStartMinute: 900, travelOutMinutes: 60, travelBackStartMinute: 480, travelBackMinutes: 60, endDate: '2099-12-03' })).toMatchObject({ travelBackStartMinute: 480 });
  });

  test('only a site visit carries travel', () => {
    expect(ask(TRAVEL, WFH)).toEqual({ travelOutStartMinute: null, travelOutMinutes: null, travelBackStartMinute: null, travelBackMinutes: null });
  });

  test('review round 2: only the legs that are written count, and the words say so', () => {
    // Sun 29 Nov – Wed 2 Dec 2099: getting there (Sunday) is not written.
    const sunToWed = { ...TRAVEL, startDate: toDay('2099-11-29'), endDate: toDay('2099-12-02') };
    const working = [toDay('2099-11-30'), toDay('2099-12-01'), toDay('2099-12-02')];
    expect(site.travelWords(sunToWed, working)).toBe('1.5 h travel, no tickets (travel on a non-working day is not counted)');
    // Sat 5 – Sun 6 Dec: no working day at either end.
    expect(site.travelWords({ ...TRAVEL, startDate: toDay('2099-12-05'), endDate: toDay('2099-12-06') }, [])).toBe('Travel on a non-working day only: no tickets held back');
    expect(site.travelWords({ ...TRAVEL, startDate: toDay(D), endDate: toDay(D) }, [toDay(D)])).toBe('3 h travel, no tickets');
  });

  test('the summary words: "3 h travel, no tickets"', () => {
    expect(site.travelWords(TRAVEL)).toBe('3 h travel, no tickets');
    expect(site.travelWords({ travelOutMinutes: 45 })).toBe('0.8 h travel, no tickets');
    expect(site.travelWords({})).toBe('');
  });
});

describe('booking a site visit with travel', () => {
  const shaped = (type, start = D, end = D) => ({ leaveType: type, startDate: toDay(start), endDate: toDay(end), dayPart: 'full', startMinute: null, endMinute: null, dates: [toDay(start)], days: 1, hours: 8, note: null });
  beforeEach(() => {
    spy('ensurePerson', async (u) => ({ email: u.email, name: u.name || 'Someone', workdays: [1, 2, 3, 4, 5], dailyHours: 8 }));
    spy('_decideFor', async () => ({ outcome: 'approved', reason: null, fired: [] }));
    spy('getSettings', async () => ({ outlookEventsEnabled: false, autoRepliesEnabled: false, yearStartMonth: 1 }));
    spy('getRequest', async (id) => ({ id }));
    spy('project', async () => ({ written: 1 }));
    spy('_teamsSubmitted', async () => {});
    prismaMock.avRequest.findFirst.mockResolvedValue(null);
    prismaMock.avRequest.create.mockImplementation(async ({ data }) => ({ id: 9101, ...data }));
  });

  test('the travel is stored with the place', async () => {
    spy('_shape', async () => shaped(SITE));
    await svc.submit(ME, { leaveTypeId: 4, startDate: D, siteOfficeId: 2, ...TRAVEL });
    expect(prismaMock.avRequest.create.mock.calls[0][0].data).toMatchObject({ siteOfficeId: 2, ...TRAVEL, status: 'approved' });
  });

  test('a bad leg is refused and nothing is written', async () => {
    spy('_shape', async () => shaped(SITE));
    await expect(svc.submit(ME, { leaveTypeId: 4, startDate: D, siteOfficeId: 2, travelOutStartMinute: 480, travelOutMinutes: 2000 })).rejects.toThrow('12 hours');
    expect(prismaMock.avRequest.create).not.toHaveBeenCalled();
  });

  test('a serialized request carries its travel', () => {
    expect(serializeRequest({ id: 7, email: ME.email, leaveTypeId: 4, startDate: toDay(D), endDate: toDay(D), ...TRAVEL })).toMatchObject(TRAVEL);
    expect(serializeRequest({ id: 8, email: ME.email, leaveTypeId: 1, startDate: toDay(D), endDate: toDay(D) })).toMatchObject({ travelOutMinutes: null, travelBackMinutes: null });
  });
});

describe('the dashboard rows (technician_leaves rebuild)', () => {
  beforeEach(() => {
    prismaMock.avPerson.findUnique.mockResolvedValue({ email: ME.email, workdays: [1, 2, 3, 4, 5] });
    spy('_holidays', async () => []);
    spy('_projectionTargets', async () => [{ id: 11, workspaceId: 1 }]);
    prismaMock.technicianLeave.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.technicianLeave.create.mockResolvedValue({});
  });
  const req = (extra) => ({ id: 9101, email: ME.email, leaveTypeId: 4, status: 'approved', startDate: toDay(D), endDate: toDay(D), dayPart: 'full', siteOfficeId: 2, ...extra });
  const rows = () => prismaMock.technicianLeave.create.mock.calls.map(([{ data }]) => data);

  test('one day with travel: the visit, then two away windows at the right local times', async () => {
    prismaMock.avLeaveType.findUnique.mockResolvedValue(SITE);
    const res = await svc.project(req(TRAVEL));
    const written = rows();
    expect(written).toHaveLength(3);
    expect(written[0]).toMatchObject({ vtLeaveId: 'av:9101:w1', leaveTypeName: 'Site visit', isFullDay: true, siteLocation: 'Kelowna' });
    expect(written[1]).toMatchObject({ vtLeaveId: 'av:9101:w1:out', leaveTypeName: 'Travel', category: 'OTHER', isFullDay: false, halfDayPart: 'AM', startMinute: 480, endMinute: 570, status: 'APPROVED' });
    expect(written[2]).toMatchObject({ vtLeaveId: 'av:9101:w1:back', leaveTypeName: 'Travel', category: 'OTHER', isFullDay: false, halfDayPart: 'PM', startMinute: 930, endMinute: 1020 });
    expect(written[1].leaveDate).toEqual(toDay(D));
    expect(written[2]).not.toHaveProperty('siteLocation');
    // The rebuild replaces the travel rows too, and keeps them on a full reproject.
    expect(prismaMock.technicianLeave.deleteMany).toHaveBeenCalledWith({ where: { vtLeaveId: { in: ['av:9101:w1', 'av:9101:w1:out', 'av:9101:w1:back'] } } });
    expect(res.keys).toEqual(['av:9101:w1', 'av:9101:w1:out', 'av:9101:w1:back']);
  });

  test('a range: getting there on the first day only, coming back on the last day only', async () => {
    prismaMock.avLeaveType.findUnique.mockResolvedValue(SITE);
    await svc.project(req({ startDate: toDay('2099-12-01'), endDate: toDay('2099-12-03'), ...TRAVEL }));
    const travel = rows().filter((r) => r.leaveTypeName === 'Travel');
    expect(travel.map((r) => [r.leaveDate.toISOString().slice(0, 10), r.vtLeaveId.split(':').pop(), r.startMinute, r.endMinute])).toEqual([
      ['2099-12-01', 'out', 480, 570],
      ['2099-12-03', 'back', 930, 1020],
    ]);
    expect(rows().filter((r) => r.leaveTypeName === 'Site visit')).toHaveLength(3);
  });

  test('review: a Sun–Wed visit writes no Monday travel row (getting there was on Sunday); coming back stays on Wednesday', async () => {
    prismaMock.avLeaveType.findUnique.mockResolvedValue(SITE);
    // Sun 29 Nov – Wed 2 Dec 2099: the working days are Mon 30, Tue 1, Wed 2.
    await svc.project(req({ startDate: toDay('2099-11-29'), endDate: toDay('2099-12-02'), ...TRAVEL }));
    const travel = rows().filter((r) => r.leaveTypeName === 'Travel');
    expect(travel.map((r) => [r.leaveDate.toISOString().slice(0, 10), r.vtLeaveId.split(':').pop()])).toEqual([['2099-12-02', 'back']]);
    expect(rows().some((r) => r.leaveTypeName === 'Travel' && r.leaveDate.toISOString().startsWith('2099-11-30'))).toBe(false);
  });

  test('review: a visit ending on a Saturday writes no Friday travel back', () => {
    // Fri 4 – Sat 5 Dec 2099: the last working day (Fri) is not the end date.
    const windows = site.travelWindows({ ...TRAVEL, startDate: toDay('2099-12-04'), endDate: toDay('2099-12-05') }, [toDay('2099-12-04')]);
    expect(windows.map((w) => w.leg)).toEqual(['out']);
  });

  test('review: a Toronto person enters Toronto times; the rows are in the workspace zone (Vancouver)', async () => {
    prismaMock.avLeaveType.findUnique.mockResolvedValue(SITE);
    spy('_projectionTargets', async () => [{ id: 11, workspaceId: 1, timezone: 'America/Toronto' }]);
    // December: Toronto is UTC−5, BC UTC−7 (permanent since Nov 2026, tzdata 2026e): two hours apart.
    // Leaves Toronto 08:00 for 1.5 h = 06:00–07:30 in Vancouver; back 15:30–17:00 Toronto = 13:30–15:00 Vancouver.
    await svc.project(req(TRAVEL));
    const travel = rows().filter((r) => r.leaveTypeName === 'Travel');
    expect(travel.map((r) => [r.startMinute, r.endMinute, r.halfDayPart])).toEqual([[360, 450, 'AM'], [810, 900, 'PM']]);
    expect(site.travelInZone({ date: toDay(D), startMinute: 480, endMinute: 570 }, 'America/Toronto', 'America/Toronto')).toMatchObject({ startMinute: 480 });
  });

  test('review: a change that sends no travel keeps it; null clears it', () => {
    const existing = { ...TRAVEL };
    expect(site.travelFieldsFor({ leaveType: SITE, input: { startDate: D, endDate: D }, existing })).toEqual(TRAVEL);
    expect(site.travelFieldsFor({ leaveType: SITE, input: { startDate: D, endDate: D, travelOutStartMinute: null, travelOutMinutes: null, travelBackStartMinute: null, travelBackMinutes: null }, existing }))
      .toEqual({ travelOutStartMinute: null, travelOutMinutes: null, travelBackStartMinute: null, travelBackMinutes: null });
  });

  test('no travel, or not a site visit: no travel rows', async () => {
    prismaMock.avLeaveType.findUnique.mockResolvedValue(SITE);
    await svc.project(req({}));
    expect(rows().map((r) => r.leaveTypeName)).toEqual(['Site visit']);
    prismaMock.technicianLeave.create.mockClear();
    prismaMock.avLeaveType.findUnique.mockResolvedValue(WFH);
    await svc.project(req({ leaveTypeId: 3, ...TRAVEL }));
    expect(rows().map((r) => r.leaveTypeName)).toEqual(['Working from home']);
  });
});

describe('at work during travel and on site', () => {
  // The rows the rebuild writes for a one-day visit with travel (8:00–9:30 and 15:30–17:00).
  const DAY = toDay(D);
  const VISIT = { leaveDate: DAY, leaveTypeName: 'Site visit', category: 'OTHER', status: 'APPROVED', isFullDay: true, siteLocation: 'Kelowna' };
  const OUT = { leaveDate: DAY, leaveTypeName: 'Travel', category: 'OTHER', status: 'APPROVED', isFullDay: false, halfDayPart: 'AM', startMinute: 480, endMinute: 570 };
  const BACK = { leaveDate: DAY, leaveTypeName: 'Travel', category: 'OTHER', status: 'APPROVED', isFullDay: false, halfDayPart: 'PM', startMinute: 930, endMinute: 1020 };
  const at = (hhmm) => fromZonedTime(`${D}T${hhmm}:00`, BC);
  const urgent = (hhmm, leaves) => atWork(TECH, at(hhmm), { leaves, leaveTimezone: BC });

  test('urgent response: away while travelling, at work on site', () => {
    const leaves = [VISIT, OUT, BACK];
    expect(urgent('08:30', leaves)).toMatchObject({ atWork: false, reason: 'half_day_leave', nextStartLocal: '09:30' });
    expect(urgent('12:00', leaves)).toMatchObject({ atWork: true, reason: 'at_work' });
    expect(urgent('15:45', leaves)).toMatchObject({ atWork: false, reason: 'half_day_leave' });
  });

  test('urgent response: a new owner needs shift left before the travel back', () => {
    // At 15:00 the travel back starts in 30 minutes: not enough for a 60-minute minimum.
    expect(atWork(TECH, at('15:00'), { leaves: [VISIT, OUT, BACK], leaveTimezone: BC, minShiftLeftMinutes: 60 })).toMatchObject({ atWork: false, reason: 'shift_ending', shiftLeftMinutes: 30 });
  });

  test('assignment (shares / "out now"): on leave during travel only', () => {
    const leaves = [VISIT, OUT, BACK];
    expect(onLeaveAt(leaves, at('08:30'), BC)).toBe(true);
    expect(onLeaveAt(leaves, at('12:00'), BC)).toBe(false);
    expect(onLeaveAt(leaves, at('16:00'), BC)).toBe(true);
  });

  test('a site visit or WFH day without travel stays "at work" all day', () => {
    const wfh = { leaveDate: DAY, leaveTypeName: 'Working from home', category: 'WFH', status: 'APPROVED', isFullDay: true };
    ['08:30', '12:00', '16:00'].forEach((t) => {
      expect(urgent(t, [VISIT]).atWork).toBe(true);
      expect(urgent(t, [wfh]).atWork).toBe(true);
      expect(onLeaveAt([VISIT, wfh], at(t), BC)).toBe(false);
    });
  });

  test('a vacation day is still away all day (unchanged)', () => {
    const off = { leaveDate: DAY, leaveTypeName: VACATION.name, category: 'OFF', status: 'APPROVED', isFullDay: true };
    expect(urgent('12:00', [off])).toMatchObject({ atWork: false, reason: 'on_leave' });
  });
});
