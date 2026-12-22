/**
 * Scheduled tickets: the repeat choices (QA 12-21 #3 adds "monthly on the
 * 3rd Thursday" / "the last Friday"). Pure helpers, so the create form and the
 * scheduled list say the same thing.
 *
 * The first fire anchors the pattern (the server reads its weekday in the
 * workspace time zone); the form only picks which week of the month.
 */

export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const NTH_WEEKS = [1, 2, 3, 4, 'last'];
const ORDINAL = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: '5th', last: 'last', '-1': 'last' };

export const ordinalWord = (week) => ORDINAL[String(week)] || String(week);

/** 'yyyy-MM-dd…' (the date part of a datetime-local value) → its parts, or null. */
function dateParts(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const date = new Date(Date.UTC(y, mo, d));
  if (date.getUTCMonth() !== mo || date.getUTCDate() !== d) return null;
  return { y, mo, d, weekday: date.getUTCDay(), monthDays: new Date(Date.UTC(y, mo + 1, 0)).getUTCDate() };
}

/**
 * Where a date sits in its month: 17 Dec 2026 → { week: 3, isLast: false,
 * weekday: 4, weekdayName: 'Thursday' }. 31 Dec 2026 → week 5, isLast.
 */
export function weekdayPosition(value) {
  const p = dateParts(value);
  if (!p) return null;
  return { week: Math.ceil(p.d / 7), isLast: p.d + 7 > p.monthDays, weekday: p.weekday, weekdayName: WEEKDAY_NAMES[p.weekday] };
}

/** The week offered first for a date: its own (1-4), and 'last' for a fifth one. */
export function defaultWeek(value) {
  const pos = weekdayPosition(value);
  if (!pos) return 3;
  return pos.week <= 4 ? pos.week : 'last';
}

/** "3rd Thursday" for a date and a week (the date's own week when none is given). */
export function nthWeekdayLabel(value, week = null) {
  const pos = weekdayPosition(value);
  if (!pos) return null;
  return `${ordinalWord(week ?? defaultWeek(value))} ${pos.weekdayName}`;
}

/** The repeat choice as the API takes it. */
export function repeatRequest(repeat, week) {
  if (repeat === 'monthly_nth') return { recurrence: 'monthly', recurrenceWeek: week === 'last' ? 'last' : Number(week) };
  return { recurrence: repeat || 'none' };
}

/** A stored schedule's repeat in words: "weekly", "monthly", "monthly, 3rd Thursday", "monthly, last Friday". */
export function repeatWords(row) {
  if (!row?.recurrence || row.recurrence === 'none') return '';
  const week = row.recurrenceWeek;
  const weekday = Number(row.recurrenceWeekday);
  if (row.recurrence === 'monthly' && week !== null && week !== undefined && WEEKDAY_NAMES[weekday]) {
    return `monthly, ${ordinalWord(Number(week) === -1 ? 'last' : week)} ${WEEKDAY_NAMES[weekday]}`;
  }
  return row.recurrence;
}
