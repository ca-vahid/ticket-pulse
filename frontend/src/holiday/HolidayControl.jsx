import { OFF_SWITCH_FROM } from './acts';
import { holidayTurnedOff, setHolidayOff, useHoliday } from './holidayState';

/** Account menu, from 28 December: a quiet way out of the holiday look. */
export default function HolidayControl() {
  const act = useHoliday();
  const off = !act && holidayTurnedOff();
  if (Date.now() < OFF_SWITCH_FROM || (!act && !off)) return null;
  return (
    <button
      type="button"
      onClick={() => setHolidayOff(!off)}
      data-testid="holiday-control"
      className="tp-focus-ring block w-full px-3 py-2 text-left text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      {off ? 'Bring back the holiday look' : 'Turn off the holiday look'}
    </button>
  );
}
