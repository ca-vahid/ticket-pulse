import { useId } from 'react';
import { effectiveWeek, nthWeekdayLabel, ordinalWord, weekChoices, weekdayPosition } from '../../utils/scheduleRepeat';

const SELECT = 'tp-focus-ring w-full text-sm bg-card border border-input rounded-lg px-2 py-2 text-foreground/85';

/**
 * "Schedule for later" → how it repeats. QA 12-21 #3 adds, next to "Repeat
 * monthly", "Repeat monthly on the 3rd Thursday": the weekday is the picked
 * date's, and the week starts as the date's own position (a fifth Thursday
 * starts as "last"). Picking it shows a line saying what happens, and a
 * select only when the date fits two weeks (4th and last).
 *
 * `week` is '' while it follows the date.
 */
export default function ScheduleRepeatPicker({ at, repeat, week = '', onRepeat, onWeek }) {
  const hintId = useId();
  const pos = weekdayPosition(at);
  const choices = weekChoices(at);
  // A week picked for another date that no longer fits falls back to the date's own.
  const effective = effectiveWeek(at, week);
  const nthLabel = pos ? `Repeat monthly on the ${nthWeekdayLabel(at)}` : 'Repeat monthly on a weekday (3rd Thursday…)';
  const firstDay = pos ? new Date(`${String(at).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : null;
  return (
    <div className="space-y-2" data-testid="schedule-repeat">
      <select
        value={repeat}
        onChange={(e) => { onRepeat(e.target.value); if (e.target.value !== 'monthly_nth') onWeek(''); }}
        aria-label="Repeat"
        title="Repeats at the picked time — weekly on that weekday, monthly on that day or on that weekday of the month, yearly on that date"
        className={`${SELECT} mt-2`}
      >
        <option value="none">One time</option>
        <option value="weekly">Repeat weekly</option>
        <option value="monthly">Repeat monthly</option>
        <option value="monthly_nth">{nthLabel}</option>
        <option value="yearly">Repeat yearly</option>
      </select>
      {repeat === 'monthly_nth' && (
        <div className="space-y-1">
          {/* Review: only the weeks this date really is (the 25th of a 31-day month is both the 4th and the last Friday). */}
          {choices.length > 1 && (
            <label className="flex items-center gap-2 text-sm text-foreground/85">
              <span className="shrink-0">On the</span>
              <select
                value={String(effective)}
                onChange={(e) => onWeek(e.target.value === 'last' ? 'last' : Number(e.target.value))}
                aria-label="Which week of the month"
                aria-describedby={hintId}
                className={SELECT}
              >
                {choices.map((w) => <option key={w} value={String(w)}>{ordinalWord(w)} {pos.weekdayName}</option>)}
              </select>
            </label>
          )}
          <p id={hintId} className="text-xs text-muted-foreground" data-testid="schedule-repeat-hint">
            {pos
              ? `First ticket ${firstDay}, then the ${nthWeekdayLabel(at, effective)} of each month, at the same time.`
              : 'Pick the first date: its weekday is the one that repeats.'}
          </p>
        </div>
      )}
    </div>
  );
}
