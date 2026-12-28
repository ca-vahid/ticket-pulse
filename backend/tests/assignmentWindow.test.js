import { nextAssignmentWindow } from '../src/utils/assignmentWindow.js';

const enabledDays = [1, 2, 3, 4, 5].map((dayOfWeek) => ({ dayOfWeek, startTime: '05:00' }));
const tz = 'America/Vancouver';
const at = (iso, holidays = []) => nextAssignmentWindow({ now: new Date(iso), tz, enabledDays, isHolidayDate: (d) => holidays.includes(d) });

describe('nextAssignmentWindow', () => {
  test('an ordinary evening: tomorrow; before opening: today', () => {
    expect(at('2026-12-15T04:00:00Z').label).toBe('Tomorrow at 5 AM PT'); // Mon evening
    expect(at('2026-12-15T11:00:00Z').label).toBe('Today at 5 AM PT'); // Tue, early morning
  });

  test('holidays are skipped: Christmas Eve waits past Christmas, the weekend and the observed Boxing Day', () => {
    const window = at('2026-12-25T04:00:00Z', ['2026-12-25', '2026-12-28']); // Thu 24 Dec, evening
    expect(window).toEqual(expect.objectContaining({ dayName: 'Tuesday', daysUntil: 5, label: 'Tuesday at 5 AM PT' }));
  });

  test('on the holiday itself, before the usual opening time, it is not "Today"', () => {
    expect(at('2026-12-28T11:00:00Z', ['2026-12-28']).label).toBe('Tomorrow at 5 AM PT');
  });

  test('no working day in two weeks: null', () => {
    expect(nextAssignmentWindow({ now: new Date('2026-12-15T04:00:00Z'), tz, enabledDays: [] })).toBeNull();
  });
});
