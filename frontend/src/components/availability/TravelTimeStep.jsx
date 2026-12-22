import { useId } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Switch } from '../ui';
import { INPUT, fmtDay, minuteToTime, timeToMinute } from './availabilityUi';

/**
 * Site-visit travel time (QA 12-21 #5, the QA mockup): an optional step in
 * the booking card. "Getting there" (leave at, travel for) is on the first
 * day, "Coming back" (leave site at, travel for) on the last. While travelling
 * no tickets are assigned; on site the person stays available. A small day
 * timeline shows Travel / On site / Travel.
 *
 * Smart preset (kept simple): when the site is the person's own office (or an
 * office of the same name) the travel starts at 30 minutes, otherwise 1.5 h.
 * The person can change it; once they do, the preset leaves it alone.
 */

export const TRAVEL_STEP_MINUTES = 15;
export const TRAVEL_MAX_MINUTES = 12 * 60;
const SHIFT_START = 8 * 60;
const SHIFT_END = 17 * 60;
const SAME_CITY_MINUTES = 30;
const OTHER_CITY_MINUTES = 90;

export const emptyTravel = () => ({
  on: false, outStart: minuteToTime(SHIFT_START), outMinutes: OTHER_CITY_MINUTES,
  backOn: true, backStart: minuteToTime(SHIFT_END - OTHER_CITY_MINUTES), backMinutes: OTHER_CITY_MINUTES, touched: false,
});

/** The form's travel from a stored request (changing a waiting one). */
export function travelFromRequest(r) {
  const out = Number.isInteger(r?.travelOutStartMinute) && r?.travelOutMinutes > 0;
  const back = Number.isInteger(r?.travelBackStartMinute) && r?.travelBackMinutes > 0;
  if (!out && !back) return emptyTravel();
  const base = emptyTravel();
  return {
    on: true,
    outStart: out ? minuteToTime(r.travelOutStartMinute) : base.outStart,
    outMinutes: out ? r.travelOutMinutes : base.outMinutes,
    backOn: back,
    backStart: back ? minuteToTime(r.travelBackStartMinute) : base.backStart,
    backMinutes: back ? r.travelBackMinutes : base.backMinutes,
    touched: true,
  };
}

/**
 * Minutes to suggest for the trip: 30 when the site is the person's own office
 * (same id or same office name), 90 for any other office or an "Other site".
 */
export function travelPreset({ personOfficeId = null, siteOfficeId = '', offices = [] } = {}) {
  const site = (offices || []).find((o) => String(o.id) === String(siteOfficeId));
  const home = (offices || []).find((o) => String(o.id) === String(personOfficeId));
  if (site && home && (site.id === home.id || String(site.name).trim().toLowerCase() === String(home.name).trim().toLowerCase())) return SAME_CITY_MINUTES;
  return OTHER_CITY_MINUTES;
}

const NO_TRAVEL_BODY = { travelOutStartMinute: null, travelOutMinutes: null, travelBackStartMinute: null, travelBackMinutes: null };

/**
 * The API fields for the travel. Always all four for a site visit: null is
 * "no travel that way" (review: a change that leaves them out keeps the old ones).
 */
export function travelBody(travel) {
  if (!travel?.on) return { ...NO_TRAVEL_BODY };
  return {
    ...NO_TRAVEL_BODY,
    travelOutStartMinute: timeToMinute(travel.outStart),
    travelOutMinutes: Number(travel.outMinutes),
    ...(travel.backOn ? { travelBackStartMinute: timeToMinute(travel.backStart), travelBackMinutes: Number(travel.backMinutes) } : {}),
  };
}

/** A shift ("08:30"–"16:30") in minutes, or the 08:00–17:00 default. */
export function shiftMinutes(start = null, end = null) {
  const s = start ? timeToMinute(String(start).slice(0, 5)) : null;
  const e = end ? timeToMinute(String(end).slice(0, 5)) : null;
  return Number.isFinite(s) && Number.isFinite(e) && e > s ? { start: s, end: e } : { start: SHIFT_START, end: SHIFT_END };
}

/** "your time, Toronto" from a zone ("America/Toronto"); "your time" when unknown. */
export function zoneWords(timezone, { other = false } = {}) {
  if (other) return 'their local time';
  const city = String(timezone || '').split('/').pop().replace(/_/g, ' ');
  return city ? `your time, ${city}` : 'your time';
}

/** "1.5 h" / "45 min". */
export function hoursWords(minutes) {
  const m = Number(minutes) || 0;
  if (m < 60) return `${m} min`;
  return `${Math.round((m / 60) * 100) / 100} h`;
}

/** Mon–Fri ('yyyy-MM-dd'), the default working week. */
const weekdayKey = (key) => { const d = new Date(`${String(key).slice(0, 10)}T12:00:00Z`); return d.getUTCDay() >= 1 && d.getUTCDay() <= 5; };

/**
 * Is a day ('yyyy-MM-dd') one the person works? Their own week when known
 * (`workdays`, ISO weekdays 1 = Monday … 7 = Sunday, as Vacation Pulse keeps
 * it), else Monday to Friday; never a holiday in `holidaySet`.
 */
export function workdayCheck(workdays = null, holidaySet = null) {
  const week = Array.isArray(workdays) && workdays.length ? new Set(workdays.map(Number)) : null;
  return (key) => {
    const k = String(key).slice(0, 10);
    if (holidaySet?.has?.(k)) return false;
    if (!week) return weekdayKey(k);
    const dow = new Date(`${k}T12:00:00Z`).getUTCDay();
    return week.has(dow === 0 ? 7 : dow);
  };
}

/**
 * "3 h travel, no tickets" for the footer and My requests; '' when off.
 * Review round 2: getting there counts only when the first day is a working
 * day, coming back only when the last one is (the server writes no travel on
 * a non-working day), and the words say when a leg was left out.
 */
export function travelSummary(travel, { startDate = null, endDate = null, isWorkday = weekdayKey } = {}) {
  if (!travel?.on) return '';
  const outAsked = Number(travel.outMinutes) || 0;
  const backAsked = travel.backOn ? Number(travel.backMinutes) || 0 : 0;
  const last = endDate || startDate;
  const out = !startDate || isWorkday(startDate) ? outAsked : 0;
  const back = !last || isWorkday(last) ? backAsked : 0;
  const total = out + back;
  if (!total) return outAsked + backAsked ? 'Travel on a non-working day only: no tickets held back' : '';
  return `${hoursWords(total)} travel, no tickets${total < outAsked + backAsked ? ' (travel on a non-working day is not counted)' : ''}`;
}

/** What is wrong with the travel, in plain words, or null. */
export function travelProblem(travel, { single = true } = {}) {
  if (!travel?.on) return null;
  const out = timeToMinute(travel.outStart);
  if (out === null || Number.isNaN(out)) return 'Pick when you leave';
  if (out + Number(travel.outMinutes) > 24 * 60) return 'Getting there has to end by midnight';
  if (!travel.backOn) return null;
  const back = timeToMinute(travel.backStart);
  if (back === null || Number.isNaN(back)) return 'Pick when you leave the site';
  if (back + Number(travel.backMinutes) > 24 * 60) return 'Coming back has to end by midnight';
  if (single && back < out + Number(travel.outMinutes)) return 'You leave the site before you get there: change one of the times';
  return null;
}

const hhmm = (m) => minuteToTime(Math.max(0, Math.min(1440, m))).replace(/^0(\d):/, '$1:');

/** − [1.5 h] + : the trip length, in 15-minute steps. */
function DurationStepper({ label, value, onChange }) {
  const id = useId();
  const btn = 'tp-focus-ring flex w-9 items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30';
  const step = (d) => onChange(Math.min(TRAVEL_MAX_MINUTES, Math.max(TRAVEL_STEP_MINUTES, Number(value) + d * TRAVEL_STEP_MINUTES)));
  return (
    <div role="group" aria-label={`${label}, travel for`} className="grid min-w-0 gap-1 text-sm">
      <span id={id} aria-hidden="true" className="text-xs font-medium text-muted-foreground">Travel for</span>
      <span className="inline-flex h-9 items-stretch overflow-hidden rounded-md border border-input bg-card shadow-subtle">
        <button type="button" className={`${btn} border-r border-input`} aria-label={`${label}: shorter`} disabled={value <= TRAVEL_STEP_MINUTES} onClick={() => step(-1)}>
          <Minus className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <output className="flex min-w-[4.5rem] flex-1 items-center justify-center text-sm font-semibold tabular-nums text-foreground" aria-live="polite" aria-label={`${label}: ${hoursWords(value)}`}>
          {hoursWords(value)}
        </output>
        <button type="button" className={`${btn} border-l border-input`} aria-label={`${label}: longer`} disabled={value >= TRAVEL_MAX_MINUTES} onClick={() => step(1)}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}

// Travel: the foreground colour with faint stripes (dark in light mode, light in dark mode); on site: a soft amber.
const TRAVEL_FILL = 'bg-foreground/80 text-background [background-image:repeating-linear-gradient(135deg,transparent_0_6px,hsl(var(--background)/0.14)_6px_12px)]';
const SITE_FILL = 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-100';

/**
 * One day as a bar: Travel / On site / Travel. `segments` are
 * [{ kind: 'travel'|'site', from, to }] in minutes. The axis runs 6:00–20:00,
 * wider when the travel starts earlier or ends later.
 */
export function TravelDay({ label, segments }) {
  const starts = segments.map((s) => s.from);
  const ends = segments.map((s) => s.to);
  const from = Math.min(6 * 60, Math.floor(Math.min(...starts) / 120) * 120);
  const to = Math.max(20 * 60, Math.ceil(Math.max(...ends) / 120) * 120);
  const span = to - from;
  const pct = (m) => `${((m - from) / span) * 100}%`;
  const ticks = [];
  for (let m = from; m <= to; m += 120) ticks.push(m);
  return (
    <div className="space-y-1.5" data-testid="travel-day">
      <p className="text-xs font-semibold text-foreground">{label}</p>
      <div className="relative h-9 overflow-hidden rounded-md bg-muted" aria-hidden="true">
        {segments.map((s) => (
          <span
            key={`${s.kind}-${s.from}`}
            className={`absolute inset-y-0 flex items-center justify-center overflow-hidden whitespace-nowrap text-[11px] font-semibold ${s.kind === 'travel' ? TRAVEL_FILL : SITE_FILL}`}
            style={{ left: pct(s.from), width: `calc(${pct(s.to)} - ${pct(s.from)})` }}
          >
            {s.to - s.from >= 45 ? (s.kind === 'travel' ? 'Travel' : 'On site') : ''}
          </span>
        ))}
      </div>
      <div className="relative h-4 text-[10px] tabular-nums text-muted-foreground" aria-hidden="true">
        {ticks.map((m, i) => (
          <span key={m} className={`absolute ${i === 0 ? '' : i === ticks.length - 1 ? '-translate-x-full' : '-translate-x-1/2'}`} style={{ left: pct(m) }}>{hhmm(m)}</span>
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-foreground/85">
        {segments.map((s) => (
          <li key={`l-${s.kind}-${s.from}`} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-sm ${s.kind === 'travel' ? 'bg-foreground/80' : 'bg-amber-300 dark:bg-amber-400/70'}`} />
            <span className="font-semibold tabular-nums">{hhmm(s.from)} – {hhmm(s.to)}</span>
            <span className="text-muted-foreground">{s.kind === 'travel' ? 'Travelling · no tickets' : 'On site · available'}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The bars to draw: one day, or the first and the last day of a range. */
export function travelDays(travel, { startDate, endDate, shift = null }) {
  if (!travel?.on || !startDate) return [];
  // Review: the person's own shift when known, else 08:00–17:00.
  const { start: dayStart, end: dayEnd } = shift || shiftMinutes();
  const out = timeToMinute(travel.outStart);
  const outEnd = out + Number(travel.outMinutes);
  const back = travel.backOn ? timeToMinute(travel.backStart) : null;
  const backEnd = back !== null ? back + Number(travel.backMinutes) : null;
  const single = !endDate || endDate === startDate;
  if (single) {
    const segs = [{ kind: 'travel', from: out, to: outEnd }];
    const siteEnd = back !== null ? back : Math.max(outEnd, dayEnd);
    if (siteEnd > outEnd) segs.push({ kind: 'site', from: outEnd, to: siteEnd });
    if (back !== null) segs.push({ kind: 'travel', from: back, to: backEnd });
    return [{ label: `Your day · ${fmtDay(startDate)}`, segments: segs }];
  }
  const first = [{ kind: 'travel', from: out, to: outEnd }];
  if (dayEnd > outEnd) first.push({ kind: 'site', from: outEnd, to: dayEnd });
  const days = [{ label: `First day · ${fmtDay(startDate)}`, segments: first }];
  if (back !== null) {
    const last = [];
    if (back > dayStart) last.push({ kind: 'site', from: Math.min(dayStart, back), to: back });
    last.push({ kind: 'travel', from: back, to: backEnd });
    days.push({ label: `Last day · ${fmtDay(endDate)}`, segments: last });
  }
  return days;
}

export default function TravelTimeStep({
  step, travel, onChange, startDate = '', endDate = '', presetNote = null, zone = 'your time', shift = null,
}) {
  const ids = { title: useId(), hint: useId(), out: useId(), back: useId(), backOn: useId(), problem: useId() };
  const set = (patch) => onChange({ ...travel, ...patch, touched: true });
  const single = !endDate || endDate === startDate;
  const problem = travelProblem(travel, { single });
  const days = !problem ? travelDays(travel, { startDate, endDate, shift }) : [];
  return (
    <section aria-labelledby={ids.title} className="space-y-3" data-testid="travel-time">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 id={ids.title} className="text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">{step}. Travel time</span> (optional)
          </h3>
          <p id={ids.hint} className="mt-0.5 text-xs text-muted-foreground">Tickets won&apos;t be assigned to you while you&apos;re travelling. On site, you stay available.</p>
        </div>
        <Switch
          checked={Boolean(travel.on)}
          onCheckedChange={(v) => onChange({ ...travel, on: v === true })}
          aria-labelledby={ids.title}
          aria-describedby={ids.hint}
          className="mt-0.5 shrink-0"
        />
      </div>

      {travel.on && (
        <div className="space-y-4 rounded-lg border border-border bg-muted/40 p-3 animate-fadeIn sm:p-4" data-testid="travel-panel">
          <div className="grid gap-4 md:grid-cols-2">
            <fieldset className="min-w-0 space-y-2">
              {/* The visible heading is a plain line, so it lines up with "Coming back" beside it (a legend sits higher). */}
              <legend className="sr-only">Getting there</legend>
              <p aria-hidden="true" className="flex h-6 items-center text-sm font-semibold text-foreground">Getting there</p>
              <div className="grid grid-cols-2 items-end gap-2.5">
                <label className="grid min-w-0 gap-1 text-sm">
                  <span className="text-xs font-medium text-muted-foreground">Leave at <span className="font-normal">({zone})</span></span>
                  <input id={ids.out} type="time" className={INPUT} value={travel.outStart} onChange={(e) => set({ outStart: e.target.value })} aria-label={`Getting there: leave at (${zone})`} />
                </label>
                <DurationStepper label="Getting there" value={travel.outMinutes} onChange={(m) => set({ outMinutes: m })} />
              </div>
            </fieldset>
            <fieldset className="min-w-0 space-y-2">
              <legend className="sr-only">Coming back</legend>
              <label className="flex h-6 cursor-pointer items-center gap-2 text-sm font-semibold text-foreground">
                <input id={ids.backOn} type="checkbox" className="tp-focus-ring h-4 w-4 accent-primary" checked={Boolean(travel.backOn)} onChange={(e) => set({ backOn: e.target.checked })} />
                Coming back
              </label>
              {travel.backOn ? (
                <div className="grid grid-cols-2 items-end gap-2.5">
                  <label className="grid min-w-0 gap-1 text-sm">
                    <span className="text-xs font-medium text-muted-foreground">Leave site at <span className="font-normal">({zone})</span></span>
                    <input id={ids.back} type="time" className={INPUT} value={travel.backStart} onChange={(e) => set({ backStart: e.target.value })} aria-label={`Coming back: leave site at (${zone})`} />
                  </label>
                  <DurationStepper label="Coming back" value={travel.backMinutes} onChange={(m) => set({ backMinutes: m })} />
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">No travel back (you stay over, or go straight home after work).</p>
              )}
            </fieldset>
          </div>
          {presetNote && <p className="text-xs text-muted-foreground" data-testid="travel-preset">{presetNote}</p>}
          {problem && <p id={ids.problem} role="alert" className="text-xs text-red-700 dark:text-red-300" data-testid="travel-problem">{problem}</p>}
          {days.map((d) => <TravelDay key={d.label} label={d.label} segments={d.segments} />)}
          {!single && <p className="text-xs text-muted-foreground">For a date range, getting there is on the first day and coming back is on the last.</p>}
        </div>
      )}
    </section>
  );
}
