import { jest } from '@jest/globals';

const prismaMock = {};
const ticketServiceMock = {};
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: ticketServiceMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const { formatInTimeZone, fromZonedTime } = await import('date-fns-tz');
const {
  nextOccurrence, nthWeekdayOfMonth, parseRecurrenceWeek, weekOfMonth, default: scheduledTicketService,
} = await import('../src/services/scheduledTicketService.js');
const TZ = 'America/Los_Angeles';

describe('nextOccurrence', () => {
  test('weekly advances 7 days on the wall clock', () => {
    const from = new Date('2026-07-31T12:00:00.000Z'); // Fri Jul 31, 5:00 AM PDT
    const next = nextOccurrence(from, { recurrence: 'weekly' }, TZ);
    expect(next.toISOString()).toBe('2026-08-07T12:00:00.000Z');
  });

  test('monthly clamps day 31 to shorter months and springs back', () => {
    const from = new Date('2026-07-31T12:00:00.000Z'); // Jul 31, 5:00 AM PDT
    const aug = nextOccurrence(from, { recurrence: 'monthly', recurrenceDay: 31 }, TZ);
    expect(aug.toISOString()).toBe('2026-08-31T12:00:00.000Z');
    const sep = nextOccurrence(aug, { recurrence: 'monthly', recurrenceDay: 31 }, TZ);
    // September has 30 days — clamped, still 5:00 AM local
    expect(sep.toISOString()).toBe('2026-09-30T12:00:00.000Z');
    const oct = nextOccurrence(sep, { recurrence: 'monthly', recurrenceDay: 31 }, TZ);
    // Anchor day 31 restores once the month allows it
    expect(oct.toISOString()).toBe('2026-10-31T12:00:00.000Z');
  });

  test('monthly keeps the local time across a DST boundary', () => {
    const from = new Date('2026-10-17T16:00:00.000Z'); // Oct 17, 9:00 AM PDT
    const next = nextOccurrence(from, { recurrence: 'monthly', recurrenceDay: 17 }, TZ);
    // Nov 17 is PST (UTC-8): 9:00 AM local = 17:00Z, not 16:00Z
    expect(next.toISOString()).toBe('2026-11-17T17:00:00.000Z');
  });

  test('yearly fires on the anchored month/day the following year', () => {
    const from = new Date('2026-09-17T16:00:00.000Z'); // Sep 17, 9:00 AM PDT
    const next = nextOccurrence(from, { recurrence: 'yearly', recurrenceDay: 17, recurrenceMonth: 9 }, TZ);
    expect(next.toISOString()).toBe('2027-09-17T16:00:00.000Z');
  });

  test("'none' and unknown recurrences yield null", () => {
    expect(nextOccurrence(new Date(), { recurrence: 'none' }, TZ)).toBeNull();
    expect(nextOccurrence(new Date(), { recurrence: 'sometimes' }, TZ)).toBeNull();
  });
});

// QA 12-21 #3: "monthly on the 3rd Thursday" / "the last Friday", in the workspace zone.
describe('monthly on the Nth weekday', () => {
  const BC = 'America/Vancouver';
  const local = (d, tz = BC) => formatInTimeZone(d, tz, 'yyyy-MM-dd HH:mm EEE');
  const at = (wall, tz = BC) => fromZonedTime(wall, tz);
  /** The next `count` fires after `first`, as local "yyyy-MM-dd HH:mm EEE". */
  const run = (first, rule, count, tz = BC) => {
    const out = [];
    let d = first;
    for (let i = 0; i < count; i += 1) {
      d = nextOccurrence(d, { recurrence: 'monthly', ...rule }, tz);
      out.push(local(d, tz));
    }
    return out;
  };

  test('the day of the Nth / last weekday of a month', () => {
    // December 2026: Tue 1st; Thursdays 3, 10, 17, 24, 31.
    expect(nthWeekdayOfMonth(2026, 11, 4, 1)).toBe(3);
    expect(nthWeekdayOfMonth(2026, 11, 4, 3)).toBe(17);
    expect(nthWeekdayOfMonth(2026, 11, 4, -1)).toBe(31);
    // Fridays in December 2026: 4, 11, 18, 25 (four of them): the last is the 4th.
    expect(nthWeekdayOfMonth(2026, 11, 5, -1)).toBe(25);
    expect(nthWeekdayOfMonth(2026, 11, 5, 4)).toBe(25);
    // February 2027 (28 days, Mon 1st): every weekday four times.
    expect(nthWeekdayOfMonth(2027, 1, 0, -1)).toBe(28);
    // Leap February 2028: Tue 29th is the last Tuesday.
    expect(nthWeekdayOfMonth(2028, 1, 2, -1)).toBe(29);
  });

  test('which week a date is in: 17 Dec 2026 is the 3rd Thursday; 31 Dec the last', () => {
    expect(weekOfMonth(2026, 11, 17)).toEqual({ week: 3, isLast: false });
    expect(weekOfMonth(2026, 11, 24)).toEqual({ week: 4, isLast: false });
    expect(weekOfMonth(2026, 11, 31)).toEqual({ week: 5, isLast: true });
    expect(weekOfMonth(2026, 11, 25)).toEqual({ week: 4, isLast: true });
  });

  test('recurrenceWeek accepts 1-4 and last', () => {
    expect(parseRecurrenceWeek('last')).toBe(-1);
    expect(parseRecurrenceWeek(-1)).toBe(-1);
    expect(parseRecurrenceWeek('3')).toBe(3);
    expect(parseRecurrenceWeek(5)).toBeNull();
    expect(parseRecurrenceWeek(0)).toBeNull();
    expect(parseRecurrenceWeek(null)).toBeNull();
  });

  test('3rd Thursday, 13 months from Thu 17 Dec 2026 09:00 Vancouver: always the 3rd Thursday at 09:00', () => {
    const fires = run(at('2026-12-17T09:00:00'), { recurrenceWeek: 3, recurrenceWeekday: 4 }, 13);
    expect(fires).toEqual([
      '2027-01-21 09:00 Thu', '2027-02-18 09:00 Thu', '2027-03-18 09:00 Thu', '2027-04-15 09:00 Thu',
      '2027-05-20 09:00 Thu', '2027-06-17 09:00 Thu', '2027-07-15 09:00 Thu', '2027-08-19 09:00 Thu',
      '2027-09-16 09:00 Thu', '2027-10-21 09:00 Thu', '2027-11-18 09:00 Thu', '2027-12-16 09:00 Thu',
      '2028-01-20 09:00 Thu',
    ]);
  });

  test('last Friday, 13 months from Fri 25 Dec 2026, through a four-Friday February', () => {
    const fires = run(at('2026-12-25T08:30:00'), { recurrenceWeek: 'last', recurrenceWeekday: 5 }, 13);
    expect(fires[0]).toBe('2027-01-29 08:30 Fri');
    expect(fires[1]).toBe('2027-02-26 08:30 Fri');
    expect(fires[12]).toBe('2028-01-28 08:30 Fri');
    fires.forEach((f) => {
      const [date, time, dow] = f.split(' ');
      const [y, m, d] = date.split('-').map(Number);
      expect(dow).toBe('Fri');
      expect(time).toBe('08:30');
      // The last one: a week later is next month.
      expect(d + 7).toBeGreaterThan(new Date(y, m, 0).getDate());
    });
    // One a month, no month skipped.
    expect(new Set(fires.map((f) => f.slice(0, 7))).size).toBe(13);
  });

  test('last Tuesday lands on 29 Feb in a leap year', () => {
    expect(run(at('2028-01-25T10:00:00'), { recurrenceWeek: -1, recurrenceWeekday: 2 }, 1)).toEqual(['2028-02-29 10:00 Tue']);
  });

  test('a first fire before this month\'s Nth weekday fires again the same month', () => {
    // Picked Thu 3 Dec, repeat on the 3rd Thursday: next is 17 Dec, not January.
    expect(run(at('2026-12-03T09:00:00'), { recurrenceWeek: 3, recurrenceWeekday: 4 }, 2)).toEqual(['2026-12-17 09:00 Thu', '2027-01-21 09:00 Thu']);
  });

  test('BC is UTC−7 all year from Nov 2026; the wall clock is kept in a zone with DST', () => {
    const bc = nextOccurrence(at('2026-12-17T09:00:00'), { recurrence: 'monthly', recurrenceWeek: 3, recurrenceWeekday: 4 }, BC);
    // 09:00 at UTC−7 (tzdata 2026e+, as the server runs) is 16:00Z, in January too.
    expect(bc.toISOString()).toBe('2027-01-21T16:00:00.000Z');
    expect(formatInTimeZone(bc, BC, 'HH:mm')).toBe('09:00');
    // Toronto: 3rd Thursday of October (EDT) to 3rd Thursday of November (EST), still 09:00 local.
    const TO = 'America/Toronto';
    const from = at('2026-10-15T09:00:00', TO);
    expect(from.toISOString()).toBe('2026-10-15T13:00:00.000Z');
    const next = nextOccurrence(from, { recurrence: 'monthly', recurrenceWeek: 3, recurrenceWeekday: 4 }, TO);
    expect(next.toISOString()).toBe('2026-11-19T14:00:00.000Z');
  });

  test('without a week the monthly repeat is the day of the month, as before', () => {
    const next = nextOccurrence(at('2026-12-17T09:00:00'), { recurrence: 'monthly', recurrenceDay: 17 }, BC);
    expect(local(next)).toBe('2027-01-17 09:00 Sun');
  });
});

describe('schedule() stores the Nth weekday from the first fire', () => {
  beforeEach(() => {
    ticketServiceMock.validateCreateInput = jest.fn(async () => {});
    prismaMock.workspace = { findUnique: jest.fn(async () => ({ defaultTimezone: 'America/Vancouver' })) };
    prismaMock.scheduledTicket = { create: jest.fn(async ({ data }) => ({ id: 7, ...data })) };
  });

  test('3rd Thursday: week 3, weekday 4, from 17 Dec 2026 in the workspace zone', async () => {
    const first = fromZonedTime('2099-12-17T09:00:00', 'America/Vancouver'); // a Thursday, far enough ahead
    const row = await scheduledTicketService.schedule(1, { payload: { subject: 'Monthly check' }, scheduledForAt: first.toISOString(), recurrence: 'monthly', recurrenceWeek: 3 }, { email: 'coord@example.com' });
    expect(row).toMatchObject({ recurrence: 'monthly', recurrenceWeek: 3, recurrenceWeekday: 4, timezone: 'America/Vancouver', recurrenceDay: 17 });
  });

  test('"last" is stored as -1; a plain monthly repeat stores no week', async () => {
    const first = fromZonedTime('2099-12-25T09:00:00', 'America/Vancouver');
    const last = await scheduledTicketService.schedule(1, { payload: {}, scheduledForAt: first.toISOString(), recurrence: 'monthly', recurrenceWeek: 'last' }, null);
    expect(last).toMatchObject({ recurrenceWeek: -1, recurrenceWeekday: 5 });
    const plain = await scheduledTicketService.schedule(1, { payload: {}, scheduledForAt: first.toISOString(), recurrence: 'monthly' }, null);
    expect(plain.recurrenceWeek).toBeUndefined();
  });

  test('review: a week that is not the first date\'s own is refused (the weekday is read in the workspace zone)', async () => {
    const first = fromZonedTime('2099-12-17T09:00:00', 'America/Vancouver').toISOString(); // 3rd Thursday
    await expect(scheduledTicketService.schedule(1, { payload: {}, scheduledForAt: first, recurrence: 'monthly', recurrenceWeek: 1 }, null)).rejects.toThrow('The first date is not the 1st Thursday of its month');
    await expect(scheduledTicketService.schedule(1, { payload: {}, scheduledForAt: first, recurrence: 'monthly', recurrenceWeek: 'last' }, null)).rejects.toThrow('not the last Thursday');
    expect(prismaMock.scheduledTicket.create).not.toHaveBeenCalled();
    // 23:30 on Thu 17 Dec in Vancouver is already Fri 18 Dec in UTC: still the 3rd Thursday (workspace zone).
    const late = fromZonedTime('2099-12-17T23:30:00', 'America/Vancouver').toISOString();
    expect(await scheduledTicketService.schedule(1, { payload: {}, scheduledForAt: late, recurrence: 'monthly', recurrenceWeek: 3 }, null)).toMatchObject({ recurrenceWeek: 3, recurrenceWeekday: 4 });
  });

  test('review: a row with a week but no weekday is a plain monthly repeat, never "Sunday"', () => {
    const at = fromZonedTime('2026-12-17T09:00:00', 'America/Vancouver');
    const next = nextOccurrence(at, { recurrence: 'monthly', recurrenceDay: 17, recurrenceWeek: 3, recurrenceWeekday: null }, 'America/Vancouver');
    expect(formatInTimeZone(next, 'America/Vancouver', 'yyyy-MM-dd HH:mm')).toBe('2027-01-17 09:00');
  });

  test('a bad week, or a week on a weekly repeat, is refused', async () => {
    const first = fromZonedTime('2099-12-17T09:00:00', 'America/Vancouver').toISOString();
    await expect(scheduledTicketService.schedule(1, { payload: {}, scheduledForAt: first, recurrence: 'monthly', recurrenceWeek: 5 }, null)).rejects.toThrow(/1, 2, 3, 4 or last/);
    await expect(scheduledTicketService.schedule(1, { payload: {}, scheduledForAt: first, recurrence: 'weekly', recurrenceWeek: 2 }, null)).rejects.toThrow(/only for a monthly/);
  });
});
