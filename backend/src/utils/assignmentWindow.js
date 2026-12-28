import { toZonedTime } from 'date-fns-tz';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TZ_ABBREV = {
  'America/Los_Angeles': 'PT', 'America/Vancouver': 'PT',
  'America/Denver': 'MT', 'America/Edmonton': 'MT', 'America/Calgary': 'MT',
  'America/Chicago': 'CT', 'America/Winnipeg': 'CT',
  'America/New_York': 'ET', 'America/Toronto': 'ET',
  'America/Halifax': 'AT', 'America/St_Johns': 'NT',
};

/**
 * When queued assignments run next: the next opening time on a business day
 * that is not a holiday. It used to look at weekdays only, so on the eve of a
 * holiday it promised "Tomorrow" (28 Dec 2026).
 *
 * @param {object}   args
 * @param {Date}     args.now
 * @param {string}   args.tz
 * @param {Array<{dayOfWeek:number, startTime:string}>} args.enabledDays
 * @param {(date: string) => boolean} [args.isHolidayDate] 'YYYY-MM-DD' → holiday?
 */
export function nextAssignmentWindow({ now, tz, enabledDays, isHolidayDate = () => false }) {
  const zoned = toZonedTime(now, tz);
  const todayDow = zoned.getDay();
  const currentMinutes = zoned.getHours() * 60 + zoned.getMinutes();

  for (let offset = 0; offset < 14; offset++) {
    const dow = (todayDow + offset) % 7;
    const day = enabledDays.find((d) => d.dayOfWeek === dow);
    if (!day) continue;
    const date = new Date(Date.UTC(zoned.getFullYear(), zoned.getMonth(), zoned.getDate() + offset)).toISOString().slice(0, 10);
    if (isHolidayDate(date)) continue;

    const [sh, sm] = day.startTime.split(':').map(Number);
    if (offset === 0 && currentMinutes >= sh * 60 + sm) continue;

    const hour12 = sh === 0 ? 12 : sh > 12 ? sh - 12 : sh;
    const ampm = sh >= 12 ? 'PM' : 'AM';
    const timeLabel = sm > 0 ? `${hour12}:${String(sm).padStart(2, '0')} ${ampm}` : `${hour12} ${ampm}`;
    const tzAbbrev = TZ_ABBREV[tz] || tz.replace('America/', '');
    const dayLabel = offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow' : DAY_NAMES[dow];

    return {
      dayName: DAY_NAMES[dow],
      startTime: day.startTime,
      timeLabel,
      timezone: tz,
      tzAbbrev,
      daysUntil: offset,
      label: `${dayLabel} at ${timeLabel} ${tzAbbrev}`,
    };
  }
  return null;
}
