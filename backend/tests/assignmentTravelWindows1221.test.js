import { jest } from '@jest/globals';

/**
 * QA 12-21 review: a site visit's travel windows (part-day "Travel" rows) in
 * the assignment AI's tools, and the shared "away now or soon" rule that level
 * match and same-day repeats use. On site at 12:00 is available; driving at
 * 08:30 is away; a window starting within 30 minutes counts as away.
 * Invented people only (example.com).
 */

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  ticket: { findFirst: jest.fn(), findUnique: jest.fn().mockResolvedValue({ origin: 'freshservice' }), groupBy: jest.fn() },
  technician: { findMany: jest.fn() },
  technicianCompetency: { findMany: jest.fn() },
  technicianLeave: { findMany: jest.fn() },
  ticketAssignmentEpisode: { findMany: jest.fn() },
  ticketThreadEntry: { findMany: jest.fn() },
  assignmentConfig: { findUnique: jest.fn() },
  competencyCategory: { findMany: jest.fn() },
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: { getFreshServiceConfigForWorkspace: jest.fn() } }));
jest.unstable_mockModule('../src/integrations/freshservice.js', () => ({ createFreshServiceClient: jest.fn(() => ({ getGroup: jest.fn() })) }));
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({ default: { isConfigured: jest.fn(() => false), getUserProfile: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { debug: jest.fn(), error: jest.fn(), info: jest.fn(), warn: jest.fn() } }));

const { executeTool } = await import('../src/services/assignmentTools.js');
const { awayNowOrSoon } = await import('../src/services/assignmentShares/rules.js');

const people = [
  { id: 1, name: 'Ari Stone', email: 'ari@example.com', location: 'Vancouver', timezone: 'America/Vancouver', workStartTime: '08:00', workEndTime: '17:00', freshserviceId: BigInt(101) },
  { id: 2, name: 'Bo Reyes', email: 'bo@example.com', location: 'Vancouver', timezone: 'America/Vancouver', workStartTime: '08:00', workEndTime: '17:00', freshserviceId: BigInt(102) },
];
const day = new Date('2026-05-22T00:00:00.000Z');
const row = (technicianId, extra) => ({
  technicianId, leaveDate: day, status: 'APPROVED', category: 'OTHER', leaveTypeName: 'Site visit',
  isFullDay: true, halfDayPart: null, startMinute: null, endMinute: null, siteLocation: null, siteTimezone: null, ...extra,
});
// Ari: a site visit, travelling 08:00–09:30 there and 15:30–17:00 back (Vancouver minutes).
const VISIT_WITH_TRAVEL = [
  row(1, { vtLeaveId: 'av:9101:w1' }),
  row(1, { vtLeaveId: 'av:9101:w1:out', leaveTypeName: 'Travel', isFullDay: false, halfDayPart: 'AM', startMinute: 480, endMinute: 570 }),
  row(1, { vtLeaveId: 'av:9101:w1:back', leaveTypeName: 'Travel', isFullDay: false, halfDayPart: 'PM', startMinute: 930, endMinute: 1020 }),
];
// Fri 22 May 2026 in Vancouver (PDT, UTC−7).
const at = (hhmm) => new Date(`2026-05-22T${hhmm}:00-07:00`);

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(at('12:00'));
  jest.clearAllMocks();
  prismaMock.workspace.findUnique.mockResolvedValue({ defaultTimezone: 'America/Vancouver' });
  prismaMock.technician.findMany.mockResolvedValue(people);
  prismaMock.technicianCompetency.findMany.mockResolvedValue([]);
  prismaMock.assignmentConfig.findUnique.mockResolvedValue(null);
  prismaMock.ticket.groupBy.mockResolvedValue([]);
  prismaMock.ticketAssignmentEpisode.findMany.mockResolvedValue([]);
  prismaMock.ticketThreadEntry.findMany.mockResolvedValue([]);
  prismaMock.competencyCategory.findMany.mockResolvedValue([]);
});
afterEach(() => jest.useRealTimers());

const match = async () => executeTool('find_matching_agents', {}, { workspaceId: 1, ticketId: 9020 });

describe('find_matching_agents', () => {
  test('on site at 12:00: a candidate, annotated with the travel windows', async () => {
    prismaMock.technicianLeave.findMany.mockResolvedValue(VISIT_WITH_TRAVEL);
    const out = await match();
    const ari = out.matches.find((m) => m.techName === 'Ari Stone');
    expect(ari).toBeDefined();
    expect(ari.partDayAway).toEqual(['08:00–09:30', '15:30–17:00']);
    expect(ari.partDayNote).toBe('travelling 08:00–09:30, travelling 15:30–17:00, no tickets then');
    expect(out.excluded.map((e) => e.techName)).not.toContain('Ari Stone');
  });

  test('driving at 08:30: excluded, and says so', async () => {
    jest.setSystemTime(at('08:30'));
    prismaMock.technicianLeave.findMany.mockResolvedValue(VISIT_WITH_TRAVEL);
    const out = await match();
    expect(out.matches.map((m) => m.techName)).not.toContain('Ari Stone');
    expect(out.excluded.find((e) => e.techName === 'Ari Stone').reason).toBe('Travelling 08:00–09:30 (now)');
  });

  test('travel starting within 30 minutes: excluded', async () => {
    jest.setSystemTime(at('15:10'));
    prismaMock.technicianLeave.findMany.mockResolvedValue(VISIT_WITH_TRAVEL);
    const out = await match();
    expect(out.excluded.find((e) => e.techName === 'Ari Stone').reason).toBe('Travelling 15:30–17:00 (starts within 30 minutes)');
  });

  test('a full day off still excludes; a morning off is a candidate in the afternoon', async () => {
    prismaMock.technicianLeave.findMany.mockResolvedValue([
      row(1, { category: 'OFF', leaveTypeName: 'Vacation' }),
      row(2, { category: 'OFF', leaveTypeName: 'Vacation', isFullDay: false, halfDayPart: 'AM', startMinute: 0, endMinute: 720 }),
    ]);
    const out = await match();
    expect(out.excluded.find((e) => e.techName === 'Ari Stone').reason).toBe('On leave (OFF)');
    expect(out.matches.find((m) => m.techName === 'Bo Reyes')).toMatchObject({ partDayNote: 'away 00:00–12:00, no tickets then' });
  });
});

describe('get_agent_availability', () => {
  test('a site visit day lists its travel windows and says no tickets then', async () => {
    prismaMock.technicianLeave.findMany.mockResolvedValue(VISIT_WITH_TRAVEL);
    const out = await executeTool('get_agent_availability', {}, { workspaceId: 1 });
    const ari = out.inOffice.find((p) => p.techId === 1);
    expect(ari).toMatchObject({
      siteVisit: true,
      travelWindows: ['08:00–09:30', '15:30–17:00'],
      note: 'On a site visit today — working, available for assignment (may be at another office); travelling 08:00–09:30 and 15:30–17:00, no tickets then; on site otherwise',
    });
    // The same wording as a part-day leave, labelled "Travelling".
    expect(ari.availabilityNote).toContain('Travelling (off 15:30–17:00) — available now, but leaves at 15:30');
    expect(out.halfDayOff).toEqual([]);
    expect(out.off).toEqual([]);
  });
});

describe('away now or soon (level match, same-day repeats, the AI tools)', () => {
  const TZ = 'America/Vancouver';
  test('on site at 12:00 is available; driving at 08:30 is away; 15:10 is about to leave', () => {
    expect(awayNowOrSoon(VISIT_WITH_TRAVEL, at('12:00'), TZ)).toMatchObject({ away: false, reason: null });
    expect(awayNowOrSoon(VISIT_WITH_TRAVEL, at('08:30'), TZ)).toMatchObject({ away: true, reason: 'in_window', window: { label: '08:00–09:30' } });
    expect(awayNowOrSoon(VISIT_WITH_TRAVEL, at('15:10'), TZ)).toMatchObject({ away: true, reason: 'starts_soon', window: { label: '15:30–17:00' } });
    expect(awayNowOrSoon(VISIT_WITH_TRAVEL, at('17:30'), TZ).away).toBe(false);
  });

  test('a full day away is away all day; WFH and a site visit alone never are', () => {
    expect(awayNowOrSoon([row(1, { category: 'OFF', leaveTypeName: 'Vacation' })], at('12:00'), TZ)).toMatchObject({ away: true, reason: 'full_day' });
    expect(awayNowOrSoon([row(1, { category: 'WFH', leaveTypeName: 'Working from home' })], at('12:00'), TZ).away).toBe(false);
    expect(awayNowOrSoon([row(1, {})], at('08:30'), TZ).away).toBe(false);
  });

  test('rows of another day do not count', () => {
    const tomorrow = VISIT_WITH_TRAVEL.map((r) => ({ ...r, leaveDate: new Date('2026-05-23T00:00:00.000Z') }));
    expect(awayNowOrSoon(tomorrow, at('08:30'), TZ).away).toBe(false);
  });
});
