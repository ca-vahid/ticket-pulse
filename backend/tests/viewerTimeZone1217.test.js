import { jest } from '@jest/globals';

/**
 * QA 12-17 #1 — the time zone follows a travelling agent.
 *
 * Order: their own choice → an approved Vacation Pulse booking covering today
 * with a place we can place in a zone → their technician profile → the browser
 * (decided on the page).
 */
const {
  resolveViewerTimeZone,
  pickTripZone,
  zoneOfBookingPlace,
  zoneOfPlaceText,
  isValidTimeZonePreference,
  dayKeyIn,
} = await import('../src/services/viewerTimeZoneService.js');

const NOW = new Date('2026-12-17T19:00:00.000Z'); // 11:00 AM in Vancouver
const day = (key) => new Date(`${key}T00:00:00.000Z`);

function prismaWith({ preference = null, bookings = [], leaveRow = null } = {}) {
  return {
    userPreference: { findFirst: jest.fn(async () => (preference === null ? null : { value: preference })) },
    avRequest: { findMany: jest.fn(async () => bookings) },
    technicianLeave: { findFirst: jest.fn(async () => leaveRow) },
  };
}

const halifaxVisit = {
  status: 'approved', startDate: day('2026-12-15'), endDate: day('2026-12-19'),
  siteLocation: null, siteOffice: { name: 'Halifax', timezone: 'America/Halifax' },
};

describe('resolveViewerTimeZone', () => {
  test('their own choice wins over a trip and the profile', async () => {
    const prisma = prismaWith({ preference: 'Australia/Sydney', bookings: [halifaxVisit] });
    const out = await resolveViewerTimeZone({ prisma, email: 'sam.lee@example.com', technicianZone: 'America/Toronto', now: NOW });
    expect(out).toMatchObject({ zone: 'Australia/Sydney', source: 'preference', preference: 'Australia/Sydney' });
    expect(prisma.avRequest.findMany).not.toHaveBeenCalled();
  });

  test('Automatic: an approved trip covering today wins over the profile', async () => {
    const prisma = prismaWith({ preference: 'auto', bookings: [halifaxVisit] });
    const out = await resolveViewerTimeZone({ prisma, email: 'sam.lee@example.com', technicianZone: 'America/Vancouver', now: NOW });
    expect(out).toMatchObject({ zone: 'America/Halifax', source: 'trip', place: 'Halifax', preference: 'auto', profileZone: 'America/Vancouver' });
    const where = prisma.avRequest.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ status: 'approved', startDate: { lte: day('2026-12-17') }, endDate: { gte: day('2026-12-17') } });
  });

  test('a "where" text naming a known city counts (no office)', async () => {
    const trip = { ...halifaxVisit, siteOffice: null, siteLocation: 'Client site, Calgary' };
    const out = await resolveViewerTimeZone({ prisma: prismaWith({ bookings: [trip] }), email: 'sam.lee@example.com', technicianZone: 'America/Vancouver', now: NOW });
    expect(out).toMatchObject({ zone: 'America/Edmonton', source: 'trip', place: 'Client site, Calgary' });
  });

  test('a booking without a usable place is ignored → profile', async () => {
    const trip = { ...halifaxVisit, siteOffice: null, siteLocation: 'somewhere warm' };
    const out = await resolveViewerTimeZone({ prisma: prismaWith({ bookings: [trip] }), email: 'sam.lee@example.com', technicianZone: 'America/Toronto', now: NOW });
    expect(out).toMatchObject({ zone: 'America/Toronto', source: 'profile' });
  });

  test('a trip that ended yesterday → back to the profile', async () => {
    const ended = { ...halifaxVisit, startDate: day('2026-12-10'), endDate: day('2026-12-16') };
    const out = await resolveViewerTimeZone({ prisma: prismaWith({ bookings: [ended] }), email: 'sam.lee@example.com', technicianZone: 'America/Toronto', now: NOW });
    expect(out).toMatchObject({ zone: 'America/Toronto', source: 'profile' });
  });

  test('a pending (not approved) booking does not count', async () => {
    const pending = { ...halifaxVisit, status: 'pending' };
    const out = await resolveViewerTimeZone({ prisma: prismaWith({ bookings: [pending] }), email: 'sam.lee@example.com', technicianZone: 'America/Toronto', now: NOW });
    expect(out.source).toBe('profile');
  });

  test('a part-day booking (am / pm / hours) is skipped — the profile stands', async () => {
    for (const dayPart of ['am', 'pm', 'hours']) {
      const partDay = { ...halifaxVisit, dayPart };
      const out = await resolveViewerTimeZone({ prisma: prismaWith({ bookings: [partDay] }), email: 'sam.lee@example.com', technicianZone: 'America/Toronto', now: NOW });
      expect(out.source).toBe('profile');
    }
  });

  test('the booking query uses the lowercase address as is (index), full days only', async () => {
    const prisma = prismaWith({ bookings: [] });
    await resolveViewerTimeZone({ prisma, email: 'Sam.Lee@Example.com', technicianZone: 'America/Toronto', now: NOW });
    expect(prisma.avRequest.findMany.mock.calls[0][0].where).toMatchObject({ email: 'sam.lee@example.com', dayPart: 'full' });
  });

  test('a dashboard site-visit row with the office zone counts when no booking does', async () => {
    const prisma = prismaWith({ leaveRow: { siteLocation: 'Toronto', siteTimezone: 'America/Toronto' } });
    const out = await resolveViewerTimeZone({ prisma, email: 'sam.lee@example.com', technicianId: 42, technicianZone: 'America/Vancouver', now: NOW });
    expect(out).toMatchObject({ zone: 'America/Toronto', source: 'trip', place: 'Toronto' });
  });

  test('no preference, no trip, no profile → the browser decides (source browser, zone null)', async () => {
    const out = await resolveViewerTimeZone({ prisma: prismaWith(), email: 'sam.lee@example.com', technicianZone: null, now: NOW });
    expect(out).toEqual({ zone: null, source: 'browser', place: null, preference: 'auto', profileZone: null });
  });

  test('includeAutomatic: a chosen zone still says what Automatic would be (the picker line)', async () => {
    const prisma = prismaWith({ preference: 'Europe/London', bookings: [halifaxVisit] });
    const out = await resolveViewerTimeZone({ prisma, email: 'sam.lee@example.com', technicianZone: 'America/Vancouver', now: NOW, includeAutomatic: true });
    expect(out).toMatchObject({ zone: 'Europe/London', source: 'preference', automatic: { zone: 'America/Halifax', source: 'trip', place: 'Halifax' } });
  });

  test('read errors fail soft (profile)', async () => {
    const prisma = {
      userPreference: { findFirst: jest.fn(async () => { throw new Error('down'); }) },
      avRequest: { findMany: jest.fn(async () => { throw new Error('down'); }) },
      technicianLeave: { findFirst: jest.fn(async () => { throw new Error('down'); }) },
    };
    const out = await resolveViewerTimeZone({ prisma, email: 'sam.lee@example.com', technicianId: 1, technicianZone: 'America/Halifax', now: NOW });
    expect(out).toMatchObject({ zone: 'America/Halifax', source: 'profile' });
  });

  test('the preference is read user-wide (newest row, any workspace)', async () => {
    const prisma = prismaWith({ preference: 'Europe/London' });
    await resolveViewerTimeZone({ prisma, email: 'Sam.Lee@example.com', now: NOW });
    const args = prisma.userPreference.findFirst.mock.calls[0][0];
    expect(args.where).toEqual({ ownerEmail: 'sam.lee@example.com', key: 'ui.timeZone' });
    expect(args.orderBy).toEqual({ updatedAt: 'desc' });
  });
});

describe('helpers', () => {
  test('preference values: auto or a real IANA zone', () => {
    expect(isValidTimeZonePreference('auto')).toBe(true);
    expect(isValidTimeZonePreference('America/St_Johns')).toBe(true);
    expect(isValidTimeZonePreference('America/Santiago')).toBe(true);
    expect(isValidTimeZonePreference('Mars/Olympus')).toBe(false);
    expect(isValidTimeZonePreference('')).toBe(false);
    expect(isValidTimeZonePreference({ zone: 'UTC' })).toBe(false);
  });

  test('today is read in the profile zone', () => {
    expect(dayKeyIn('America/Vancouver', new Date('2026-12-18T05:00:00.000Z'))).toBe('2026-12-17');
    expect(dayKeyIn('America/Halifax', new Date('2026-12-18T05:00:00.000Z'))).toBe('2026-12-18');
  });

  test('pickTripZone skips future bookings', () => {
    const future = { ...halifaxVisit, startDate: day('2026-12-20'), endDate: day('2026-12-22') };
    expect(pickTripZone([future], '2026-12-17')).toBeNull();
  });

  test.each([
    ['London, Ontario', 'America/Toronto'],
    ['London, ON', 'America/Toronto'],
    ['London, UK', 'Europe/London'],
    ['London', 'Europe/London'],
    ['Perth, Ontario', 'America/Toronto'],
    ['Perth, Australia', 'Australia/Perth'],
    ['Portland, Maine', 'America/New_York'],
    ['Golden, BC', 'America/Edmonton'],
    ['Client site, Calgary', 'America/Edmonton'],
    ['Smalltown, Nova Scotia', 'America/Halifax'],
    ['somewhere warm', null],
    ['Vancouver, WA', 'America/Los_Angeles'],
    ['Vancouver, BC', 'America/Vancouver'],
    ['Victoria, Texas', 'America/Chicago'],
    ['Victoria, TX', null], // an abbreviation the state table does not know: skipped, not guessed
    ['Springfield, Narnia', null],
    ['Calgary, Alberta, Canada', 'America/Edmonton'],
  ])('a "where" text respects its qualifier: %s → %s', (text, zone) => {
    expect(zoneOfPlaceText(text)).toBe(zone);
  });

  test('zoneOfBookingPlace: office zone first', () => {
    expect(zoneOfBookingPlace({ siteOffice: { name: 'St. John\'s', timezone: 'America/St_Johns' }, siteLocation: 'Halifax' }))
      .toEqual({ zone: 'America/St_Johns', place: "St. John's" });
  });
});
