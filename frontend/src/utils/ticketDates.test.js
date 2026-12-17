/** @vitest-environment jsdom */
import { beforeEach, describe, expect, test } from 'vitest';
import {
  agoWords, browserTimeZone, formatPacificFull, formatPacificWhen, formatWhenIn, isRecent, isValidTimeZone, viewerTimeZone,
  viewerWhen, viewerWhenOnce, whenOnce, zoneAbbreviation, zoneCity,
} from './ticketDates';
import { isTicketListPath, readTicketList, rememberTicketList } from './lastTicketList';

const NOW = new Date('2026-11-05T20:00:00Z'); // Thu 5 Nov 2026, midday in BC

describe('ticket header dates (QA 11-05 #7)', () => {
  test('Pacific weekday-day-month with the time; the year only off-year', () => {
    expect(formatPacificWhen('2026-10-20T16:14:00Z', NOW)).toBe('Tue 20 Oct, 9:14 AM');
    // 00:30 UTC on the 21st is still the 20th in Vancouver.
    expect(formatPacificWhen('2026-10-21T00:30:00Z', NOW)).toBe('Tue 20 Oct, 5:30 PM');
    expect(formatPacificWhen('2025-12-31T18:00:00Z', NOW)).toBe('Wed 31 Dec 2025, 10:00 AM');
    expect(formatPacificWhen(null)).toBe('—');
  });

  test('tooltip has the year and the zone', () => {
    // (Dates before 1 Nov 2026 only: BC's permanent-time switch changes the
    // zone name and offset after that, depending on the runtime's tzdata.)
    expect(formatPacificFull('2026-10-20T16:14:00Z')).toBe('Tue 20 Oct 2026, 9:14 AM PDT');
  });

  test('ages in words', () => {
    const at = (ms) => new Date(NOW.getTime() - ms).toISOString();
    expect(agoWords(at(10 * 1000), NOW.getTime())).toBe('just now');
    expect(agoWords(at(5 * 60 * 1000), NOW.getTime())).toBe('5 min ago');
    expect(agoWords(at(2 * 3600 * 1000), NOW.getTime())).toBe('2 h ago');
    expect(agoWords(at(26 * 3600 * 1000), NOW.getTime())).toBe('1 day ago');
    expect(agoWords('2026-10-20T16:14:00Z', NOW.getTime())).toBe('16 days ago');
    expect(agoWords('2026-05-01T16:14:00Z', NOW.getTime())).toBe('6 months ago');
  });

  test('one reading: relative while recent, the date after a day', () => {
    const twoHours = new Date(NOW.getTime() - 2 * 3600 * 1000).toISOString();
    expect(isRecent(twoHours, NOW.getTime())).toBe(true);
    expect(whenOnce(twoHours, NOW.getTime())).toBe('2 h ago');
    expect(whenOnce('2026-10-22T20:05:00Z', NOW.getTime())).toBe('Thu 22 Oct, 1:05 PM');
  });
});

// QA 12-14 #2: the header's times in the viewer's zone. Dates before 1 Nov 2026
// only (BC's permanent-time switch depends on the runtime's tzdata).
describe('ticket header dates for the viewer (QA 12-14 #2)', () => {
  const OCT = new Date('2026-10-28T20:00:00Z');
  const AT = '2026-10-21T16:36:00Z'; // Wed 21 Oct: 9:36 AM in Vancouver, 10:36 AM in Edmonton

  test('a viewer in another zone: their time with the zone, the workspace time in the tooltip', () => {
    const at = viewerWhen(AT, { viewerZone: 'America/Edmonton', workspaceZone: 'America/Vancouver', now: OCT });
    expect(at.differs).toBe(true);
    expect(at.text).toBe('Wed 21 Oct, 10:36 AM MT');
    expect(at.title).toBe('Wed 21 Oct, 9:36 AM PT in Vancouver');
    expect(viewerWhen(AT, { viewerZone: 'America/Toronto', workspaceZone: 'America/Vancouver', now: OCT }).text).toBe('Wed 21 Oct, 12:36 PM ET');
  });

  test('the same zone (or the same clock): no zone added, the usual full tooltip', () => {
    const at = viewerWhen(AT, { viewerZone: 'America/Vancouver', workspaceZone: 'America/Vancouver', now: OCT });
    expect(at).toMatchObject({ differs: false, text: 'Wed 21 Oct, 9:36 AM', title: 'Wed 21 Oct 2026, 9:36 AM PDT' });
    expect(viewerWhen(AT, { viewerZone: 'America/Los_Angeles', workspaceZone: 'America/Vancouver', now: OCT }).differs).toBe(false);
  });

  test('a zone the browser does not know falls back; no date reads as a dash', () => {
    expect(viewerWhen(AT, { viewerZone: 'Mars/Olympus', workspaceZone: 'America/Vancouver', now: OCT }).text).toBe('Wed 21 Oct, 9:36 AM');
    expect(viewerWhen(null, { viewerZone: 'America/Edmonton' }).text).toBe('—');
  });

  test('the viewer zone: the technician zone when valid, else the browser zone', () => {
    expect(viewerTimeZone('America/Halifax')).toBe('America/Halifax');
    expect(viewerTimeZone('')).toBe(browserTimeZone() || 'America/Vancouver');
    expect(viewerTimeZone('Not/AZone')).toBe(browserTimeZone() || 'America/Vancouver');
    expect(isValidTimeZone('America/Edmonton')).toBe(true);
    expect(isValidTimeZone(null)).toBe(false);
  });

  test('recent moments still read as relative words, with the tooltip kept', () => {
    const twoHours = new Date(OCT.getTime() - 2 * 3600 * 1000).toISOString();
    const at = viewerWhenOnce(twoHours, { viewerZone: 'America/Edmonton', workspaceZone: 'America/Vancouver', now: OCT.getTime() });
    expect(at.text).toBe('2 h ago');
    expect(at.title).toMatch(/PT in Vancouver$/);
    expect(viewerWhenOnce(AT, { viewerZone: 'America/Edmonton', workspaceZone: 'America/Vancouver', now: OCT.getTime() }).text).toBe('Wed 21 Oct, 10:36 AM MT');
  });

  test('zone helpers', () => {
    expect(zoneCity('America/Port_of_Spain')).toBe('Port of Spain');
    expect(zoneAbbreviation('America/Halifax', new Date(AT))).toBe('AT');
    expect(formatWhenIn('2025-12-31T18:00:00Z', 'America/Toronto', OCT)).toBe('Wed 31 Dec 2025, 1:00 PM');
  });
});

describe('last ticket list (QA 11-05 #4)', () => {
  beforeEach(() => sessionStorage.clear());

  test('only list addresses count', () => {
    expect(isTicketListPath('/tickets')).toBe(true);
    expect(isTicketListPath('/tickets?status=Open')).toBe(true);
    expect(isTicketListPath('/tickets/123')).toBe(false);
    expect(isTicketListPath('/dashboard')).toBe(false);
    rememberTicketList(1, '/tickets/123');
    expect(readTicketList(1)).toBeNull();
  });

  test('kept per workspace, without the peek preview', () => {
    rememberTicketList(1, '/tickets?status=Open&peek=9');
    rememberTicketList(2, '/tickets?status=Pending');
    expect(readTicketList(1)).toBe('/tickets?status=Open');
    expect(readTicketList(2)).toBe('/tickets?status=Pending');
    expect(readTicketList(4)).toBeNull();
  });
});
