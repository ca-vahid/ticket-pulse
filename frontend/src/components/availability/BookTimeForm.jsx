import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Clock3, Info, Loader2, Pencil, XCircle } from 'lucide-react';
import { availabilityAPI } from '../../services/api';
import {
  BTN_LINK, BTN_PRIMARY, BTN_QUIET, COLOR_FILL, ColorSwatch, ErrorNote, Field, INPUT, TEXTAREA, Toggle, TypeGlyph,
  addDaysKey, fmtDay, fmtMinute, isSiteVisitType, leaveLabel, minuteToTime, parseDay, sitePlace, timeToMinute, todayKey, trimNum,
} from './availabilityUi';
import MonthPicker from './MonthPicker';
import TravelTimeStep, {
  emptyTravel, hoursWords, shiftMinutes, travelBody, travelFromRequest, travelPreset, travelProblem, travelSummary, zoneWords,
} from './TravelTimeStep';
import {
  LIVE_STATUSES, PAST_SENTENCE, bookedByDay, countWorkingDays, defaultTypes, mostUsedTypes, nextWeekRange, pickDay, rangeWords, requestWords, tomorrowKey,
} from './bookingModel';

/**
 * "Book time away" — and, since Nov 2026, "Change your request" for one that
 * is still waiting (someone booked Thu + Fri, then wanted only Fri, and had
 * to cancel and book again).
 *
 * Redesigned for QA 11-25 #1 (the QA mockup, refined) as three numbered steps:
 *   1. What   four quiet tiles (pictogram and colour as on the Overview):
 *             Working from home, Appointment, Vacation, Sick (QA 11-26 #1, by
 *             type key; a type switched off leaves its slot to the next one).
 *             The person's most-used of the four starts picked. "More types
 *             (N)" opens the rest in place as their own toggle buttons (the
 *             picked one takes the 4th tile once More is closed). A site visit
 *             asks "Which office?".
 *   2. When   an inline month calendar across the card (QA 11-26 #1, rows kept
 *             modest): tap a day, tap a second day for a
 *             range, tap again to start over. Today / Tomorrow / Next week.
 *             Past days can be picked for any type (an approver confirms
 *             them, as the server says). Full day / Morning / Afternoon where
 *             the type allows half days, ranges too (or the hours for an hours
 *             type). A plain summary of the pick.
 *   3. Note   optional, or required where the type says so.
 * Footer: the server's dry run in one line ("5 working days · Vacation · Goes
 * to your approvers"), rule messages and warnings, and Send request. It stays
 * reachable on a phone (sticky above the tab bar).
 *
 * Props in (`me`, `requests`, `holidays`); the only calls are the dry run and
 * the send, so it renders in a harness with the API mocked.
 */

const DAY_PARTS = [
  { value: 'full', label: 'Full day' },
  { value: 'am', label: 'Morning' },
  { value: 'pm', label: 'Afternoon' },
];

const STRIP_MAX = 14;
/** Separator for the pick summary: a no-break space before the dot, so a wrap never starts a line with "·". */
const SEP = ' · ';
const OTHER_SITE = 'other';
const SITE_LOCATION_MAX = 160;
const VISIBLE_TYPES = 4;
// The travel fields do not change the rules' dry run.
const TRAVEL_KEYS = ['travelOutStartMinute', 'travelOutMinutes', 'travelBackStartMinute', 'travelBackMinutes'];

const emptyForm = (typeId) => ({
  leaveTypeId: typeId ? String(typeId) : '',
  startDate: '',
  endDate: '',
  open: false,
  dayPart: 'full',
  startTime: '09:00',
  endTime: '10:00',
  note: '',
  siteOfficeId: '',
  siteLocation: '',
  wantsOutlookEvent: false,
  wantsAutoReply: false,
  // QA 12-21 #5: a site visit's optional travel time.
  travel: emptyTravel(),
});

/** The form, filled in from a request being changed. */
export function formFromRequest(r) {
  return {
    leaveTypeId: String(r.leaveTypeId),
    startDate: r.startDate,
    endDate: r.endDate,
    open: false,
    dayPart: r.dayPart === 'hours' ? 'full' : (r.dayPart || 'full'),
    startTime: r.startMinute != null ? minuteToTime(r.startMinute) : '09:00',
    endTime: r.endMinute != null ? minuteToTime(r.endMinute) : '10:00',
    note: r.note || '',
    siteOfficeId: r.siteOfficeId ? String(r.siteOfficeId) : (r.siteLocation ? OTHER_SITE : ''),
    siteLocation: r.siteLocation || '',
    wantsOutlookEvent: Boolean(r.wantsOutlookEvent),
    wantsAutoReply: Boolean(r.wantsAutoReply),
    travel: travelFromRequest(r),
  };
}

/** The "Which office?" answer as the API takes it: { siteOfficeId } or { siteLocation }, or nothing. */
export function siteBody(form, type) {
  if (!isSiteVisitType(type)) return {};
  if (form.siteOfficeId === OTHER_SITE) {
    const text = String(form.siteLocation || '').trim();
    return text ? { siteLocation: text } : {};
  }
  return form.siteOfficeId ? { siteOfficeId: Number(form.siteOfficeId) } : {};
}

/** Is the site visit's place answered? */
export const siteAnswered = (form) => (form.siteOfficeId === OTHER_SITE ? Boolean(String(form.siteLocation || '').trim()) : Boolean(form.siteOfficeId));

export function buildRequestBody(form, type) {
  const isHours = type?.unit === 'hour';
  const body = {
    leaveTypeId: Number(form.leaveTypeId),
    startDate: form.startDate,
    endDate: isHours ? form.startDate : form.endDate,
    dayPart: isHours ? 'hours' : (type?.allowHalfDays ? form.dayPart : 'full'),
    note: form.note.trim() || undefined,
    ...siteBody(form, type),
    ...(isSiteVisitType(type) ? travelBody(form.travel) : {}),
  };
  if (isHours) {
    body.startMinute = timeToMinute(form.startTime);
    body.endMinute = timeToMinute(form.endTime);
  }
  return body;
}

/**
 * "Which office?" (25 Nov 2026) for a site visit: a plain select of the active
 * offices by name, then "Other site…", which opens a short text box with its
 * own visible label. `error` is shown under the control it is about (the text
 * box when "Other site…" is picked, else the select), which is marked
 * aria-invalid and described by it. Props in, so it renders on its own.
 */
export function SiteOfficeField({ offices = [], value = '', location = '', onChange, required = true, keepOfficeId = null, error = null, step = null }) {
  const uid = useId().replace(/:/g, '');
  const ids = { select: `av-site-office-${uid}`, hint: `av-site-office-${uid}-hint`, site: `av-site-text-${uid}`, error: `av-site-${uid}-error` };
  const choices = (offices || [])
    .filter((o) => o.isActive !== false || String(o.id) === String(keepOfficeId))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const other = value === OTHER_SITE;
  const officeInvalid = Boolean(error) && !other;
  const siteInvalid = Boolean(error) && other;
  const errorNote = error ? <p id={ids.error} role="alert" className="text-xs text-destructive">{error}</p> : null;
  return (
    <div className="space-y-1.5" data-testid="site-office-field">
      <div className="grid min-w-0 gap-1 text-sm">
        {/* 26 Nov 2026: in the booking form it is a numbered step like the others ("2. Where"); the label keeps its words. */}
        {step && <span className={STEP} aria-hidden="true">{step}. Where</span>}
        <label htmlFor={ids.select} className="text-xs font-medium text-muted-foreground">{required ? 'Which office? (required)' : 'Which office?'}</label>
        <select
          id={ids.select}
          className={`${INPUT}${officeInvalid ? ' border-destructive' : ''}`}
          value={value}
          onChange={(e) => onChange?.({ siteOfficeId: e.target.value, ...(e.target.value === OTHER_SITE ? {} : { siteLocation: '' }) })}
          aria-required={required}
          aria-invalid={officeInvalid || undefined}
          aria-describedby={officeInvalid ? `${ids.hint} ${ids.error}` : ids.hint}
        >
          <option value="">Pick an office…</option>
          {choices.map((o) => <option key={o.id} value={String(o.id)}>{o.name}</option>)}
          <option value={OTHER_SITE}>Other site…</option>
        </select>
        <span id={ids.hint} className="text-xs text-muted-foreground">So the team and the assigner know where you are that day.</span>
        {officeInvalid && errorNote}
      </div>
      {other && (
        <div className="grid min-w-0 gap-1 text-sm">
          <label htmlFor={ids.site} className="text-xs font-medium text-muted-foreground">{required ? 'Which site? (required)' : 'Which site?'}</label>
          <input
            id={ids.site}
            type="text"
            className={`${INPUT}${siteInvalid ? ' border-destructive' : ''}`}
            value={location}
            onChange={(e) => onChange?.({ siteOfficeId: OTHER_SITE, siteLocation: e.target.value })}
            placeholder="Client site, city or address"
            maxLength={SITE_LOCATION_MAX}
            aria-required={required}
            aria-invalid={siteInvalid || undefined}
            aria-describedby={siteInvalid ? ids.error : undefined}
          />
          {siteInvalid && errorNote}
        </div>
      )}
    </div>
  );
}

export const EXCEPTION_REASON_MIN = 3;
export const EXCEPTION_REASON_MAX = 500;

/**
 * The booking as the API takes it (Dec 2026): for whom (`onBehalfOf`, an
 * admin booking for someone else) and, for those only, the one-time
 * exception with its reason.
 */
export function bookingBody(body, { forEmail = '', exception = false, reason = '' } = {}) {
  if (!forEmail) return body;
  return {
    ...body,
    onBehalfOf: forEmail,
    ...(exception ? { exception: { reason: String(reason || '').trim() } } : {}),
  };
}

/**
 * What a one-time exception would skip, from the ordinary check for that
 * person and those dates: each rule that refuses or sends it for approval
 * ("Booking window — Working from home can be booked this week and next
 * only"), or the check's own reason when no rule is behind it (a type that
 * needs approval, a short balance, a past start). An empty list: nothing
 * stops it.
 */
export function skippedRules(check) {
  if (!check || check.outcome === 'approved' || check.outcome === 'exception') return [];
  const stops = (check.fired || []).filter((f) => f && (f.outcome === 'refuse' || f.outcome === 'needs_approval'));
  if (stops.length) return stops.map((f) => (f.message ? `${f.name} — ${f.message}` : f.name));
  return check.reason ? [check.reason] : [];
}

/** What the dry run says, in the words the form has always used. */
function verdictLook(preview, editing, forOther = false) {
  const { outcome } = preview;
  if (outcome === 'exception') return { Icon: CheckCircle2, cls: 'text-emerald-700 dark:text-emerald-300', text: 'Approved straight away as a one-time exception' };
  if (outcome === 'approved') return { Icon: CheckCircle2, cls: 'text-emerald-700 dark:text-emerald-300', text: editing ? 'The change will be approved automatically' : 'Will be approved automatically' };
  // Booking for someone else, it goes to THEIR approvers (review, Dec 2026).
  if (outcome === 'pending') return { Icon: Clock3, cls: 'text-amber-700 dark:text-amber-300', text: editing ? 'The change goes to your approvers' : forOther ? 'Goes to their approvers' : 'Goes to your approvers' };
  return { Icon: XCircle, cls: 'text-red-700 dark:text-red-300', text: preview.reason || 'This request cannot be booked' };
}

function verdictAmount(preview, unit) {
  return unit === 'hour'
    ? `${trimNum(preview.hours)} ${Number(preview.hours) === 1 ? 'hour' : 'hours'}`
    : `${trimNum(preview.days)} working ${Number(preview.days) === 1 ? 'day' : 'days'}`;
}

/** The dry run as a block (kept for other callers; the booking card uses RequestCheck). */
export function Verdict({ preview, unit, editing = false }) {
  if (!preview) return null;
  const look = verdictLook(preview, editing);
  const messages = (preview.fired || []).filter((f) => f.message && f.outcome !== 'warn' && f.message !== preview.reason);
  const warnings = preview.warnings || [];
  return (
    <div className="space-y-1.5 border-t border-border pt-3" data-testid="availability-verdict" aria-live="polite">
      <p className={`flex items-start gap-2 text-sm font-medium ${look.cls}`}>
        <look.Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{look.text}</span>
      </p>
      <p className="pl-6 text-xs text-muted-foreground">
        {verdictAmount(preview, unit)}{unit !== 'hour' && ' (weekends and holidays skipped)'}
        {preview.remaining != null && ` · ${trimNum(preview.remaining)} left after this`}
        {preview.outcome === 'pending' && preview.reason && ` · ${preview.reason}`}
      </p>
      {messages.length > 0 && (
        <ul className="space-y-0.5 pl-6 text-xs text-foreground/85">
          {messages.map((f) => <li key={`r-${f.ruleId}-${f.name}`}>{f.message}</li>)}
        </ul>
      )}
      {warnings.length > 0 && (
        <ul className="space-y-0.5 pl-6 text-xs text-amber-700 dark:text-amber-300">
          {warnings.map((w) => (
            <li key={`w-${w.ruleId}-${w.name}`} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{w.message || w.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The footer's request check in one line: "5 working days · Vacation · Goes
 * to your approvers", then what is left after it, the rules' messages and
 * warnings underneath in small type.
 */
export function RequestCheck({ preview, unit, typeName, editing = false, hideReason = null, forOther = false }) {
  if (!preview) return null;
  const look = verdictLook(preview, editing, forOther);
  const messages = (preview.fired || []).filter((f) => f.message && f.outcome !== 'warn' && f.message !== preview.reason);
  const warnings = preview.warnings || [];
  const extra = [
    preview.remaining != null ? `${trimNum(preview.remaining)} left after this` : null,
    // `hideReason`: a sentence already shown above (the past-start one), said once only.
    preview.outcome === 'pending' && preview.reason && preview.reason !== hideReason ? preview.reason : null,
  ].filter(Boolean).join(' · ');
  return (
    <div className="min-w-0 space-y-1" data-testid="availability-verdict">
      <p className="flex items-start gap-1.5 text-sm">
        <look.Icon className={`mt-0.5 h-4 w-4 shrink-0 ${look.cls}`} aria-hidden="true" />
        <span className="min-w-0">
          {preview.outcome !== 'refused' && <span className="text-foreground" data-testid="request-check-amount">{verdictAmount(preview, unit)} · {typeName} · </span>}
          <span className={`font-medium ${look.cls}`}>{look.text}</span>
        </span>
      </p>
      {extra && <p className="pl-[1.375rem] text-xs text-muted-foreground">{extra}</p>}
      {messages.length > 0 && (
        <ul className="space-y-0.5 pl-[1.375rem] text-xs text-foreground/85">
          {messages.map((f) => <li key={`r-${f.ruleId}-${f.name}`}>{f.message}</li>)}
        </ul>
      )}
      {warnings.length > 0 && (
        <ul className="space-y-0.5 pl-[1.375rem] text-xs text-amber-700 dark:text-amber-300">
          {warnings.map((w) => (
            <li key={`w-${w.ruleId}-${w.name}`} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{w.message || w.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The days in the range, one small cell each: counted days filled in the
 * type's colour, weekends and holidays struck through. (The booking card now
 * shows the range on its calendar; this stays for other callers.)
 */
export function DayStrip({ startDate, endDate, counted, color, dayPart }) {
  if (!startDate || !endDate || endDate < startDate) return null;
  const days = [];
  for (let k = startDate; k <= endDate && days.length <= STRIP_MAX; k = addDaysKey(k, 1)) days.push(k);
  const more = days.length > STRIP_MAX;
  const shown = more ? days.slice(0, STRIP_MAX) : days;
  const half = dayPart === 'am' || dayPart === 'pm';
  return (
    <div className="flex flex-wrap items-end gap-1" data-testid="availability-day-strip" aria-hidden="true">
      {shown.map((k) => {
        const d = parseDay(k);
        const weekend = d.getDay() === 0 || d.getDay() === 6;
        const counts = counted ? counted.has(k) : !weekend;
        return (
          <span
            key={k}
            title={counts ? `${fmtDay(k)} counts${half ? ` (${dayPart === 'am' ? 'morning' : 'afternoon'})` : ''}` : `${fmtDay(k)} is not a working day`}
            className={`flex w-8 flex-col items-center rounded-md py-1 text-[10px] leading-tight ${counts ? `${COLOR_FILL[color] || COLOR_FILL.slate} text-foreground` : 'bg-muted/60 text-muted-foreground/75 line-through'}`}
          >
            <span>{d.toLocaleDateString('en-CA', { weekday: 'narrow' })}</span>
            <span className="text-xs font-medium tabular-nums">{d.getDate()}</span>
          </span>
        );
      })}
      {more && <span className="pb-1 text-xs text-muted-foreground">and more…</span>}
    </div>
  );
}

const STEP = 'text-xs font-semibold text-foreground';
// Today / Tomorrow / Next week: small outlined buttons (not pills).
const QUICK_BTN = 'tp-focus-ring inline-flex items-center rounded-md border border-border px-2.5 py-1 text-xs font-medium text-primary hover:bg-muted';
// Stable defaults, so the memos below do not recompute on every render.
const NO_REQUESTS = [];
const NO_HOLIDAYS = {};

export default function BookTimeForm({
  me,
  onBooked,
  toast,
  editing = null,
  onStopEditing = null,
  presetTypeId = null,
  requests = NO_REQUESTS,
  holidays = NO_HOLIDAYS,
  today = todayKey(),
  notice = null,
  // Dec 2026: the people an admin may book for (from the roster); null = not offered.
  people = null,
}) {
  const uid = useId().replace(/:/g, '');
  const ids = {
    what: `bt-${uid}-what`, when: `bt-${uid}-when`, more: `bt-${uid}-more`, note: `bt-${uid}-note`, noteError: `bt-${uid}-note-error`, radio: `leaveType-${uid}`,
    forWhom: `bt-${uid}-for`, exception: `bt-${uid}-exception`, exceptionHint: `bt-${uid}-exception-hint`, skips: `bt-${uid}-exception-skips`,
    reason: `bt-${uid}-reason`, reasonError: `bt-${uid}-reason-error`,
  };
  // Book for someone else (admins, new bookings only): "Myself" or one of the team.
  const myEmail = String(me.person?.email || '').toLowerCase();
  // Only for an admin of the workspace on screen (me.adminHere, review Dec 2026); the server checks each person.
  const bookable = useMemo(() => (me.adminHere === true && !editing && Array.isArray(people)
    ? people.filter((p) => p?.email && String(p.email).toLowerCase() !== myEmail)
      .sort((a, b) => String(a.name || a.email).localeCompare(String(b.name || b.email)))
    : []), [me.adminHere, editing, people, myEmail]);
  const [forEmail, setForEmail] = useState('');
  const [exceptionOn, setExceptionOn] = useState(false);
  const [exceptionReason, setExceptionReason] = useState('');
  const [reasonError, setReasonError] = useState(null);
  const onBehalf = Boolean(forEmail) && bookable.some((p) => p.email === forEmail);
  const exception = onBehalf && exceptionOn;
  const forName = onBehalf ? (bookable.find((p) => p.email === forEmail)?.name || forEmail) : null;
  // 26 Nov 2026: a type switched off for the person's team (bookable false) is
  // not offered, except as the type of the waiting request being changed.
  const editingTypeId = editing?.leaveTypeId ?? null;
  const types = useMemo(() => (me.leaveTypes || [])
    .filter((t) => t.isActive !== false && (t.bookable !== false || t.id === editingTypeId))
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)), [me.leaveTypes, editingTypeId]);
  const typeById = useMemo(() => new Map((me.leaveTypes || []).map((t) => [t.id, t])), [me.leaveTypes]);
  const holidaySet = useMemo(() => new Set(Object.keys(holidays || {})), [holidays]);
  // The four tiles are fixed (QA 11-26 #1). The type that starts picked is the
  // person's most-used one when it is one of the four; with no history, the first
  // of the four in the admins' order (as before). When their most-used type is
  // kept under More types, nothing starts picked, so a quick tap-and-send never
  // books a type they did not mean (Send waits for "Pick what you're booking").
  const tiles = useMemo(() => defaultTypes(types, VISIBLE_TYPES), [types]);
  const favourite = useMemo(() => {
    const ranked = mostUsedTypes(types, requests, types.length);
    const ids = new Set(types.map((t) => t.id));
    const hasHistory = (requests || []).some((r) => LIVE_STATUSES.includes(r.status) && ids.has(r.leaveTypeId));
    if (!hasHistory) return ranked.find((t) => tiles.includes(t)) || tiles[0] || null;
    return tiles.includes(ranked[0]) ? ranked[0] : null;
  }, [types, requests, tiles]);
  const original = useMemo(() => (editing ? formFromRequest(editing) : null), [editing]);
  const preset = presetTypeId && types.some((t) => t.id === presetTypeId) ? presetTypeId : null;
  const [form, setForm] = useState(() => original || emptyForm(preset || favourite?.id));
  // Until the person picks a type, the picked tile follows their most-used one (their requests load after the form).
  const typeTouched = useRef(Boolean(original || preset));
  const [moreOpen, setMoreOpen] = useState(false);
  // While More is open the four tiles keep their places (ids); a pick there moves in when it closes.
  const [frozenTiles, setFrozenTiles] = useState(null);
  const [preview, setPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState(null);
  const [submitError, setSubmitError] = useState(null);
  const [siteError, setSiteError] = useState(null);
  const [noteError, setNoteError] = useState(null);
  const [sent, setSent] = useState(null);
  const [saving, setSaving] = useState(false);
  const seq = useRef(0);
  const formRef = useRef(null);

  useEffect(() => {
    if (typeTouched.current) return;
    const id = favourite ? String(favourite.id) : '';
    setForm((f) => (f.leaveTypeId === id ? f : { ...f, leaveTypeId: id }));
  }, [favourite]);

  const type = types.find((t) => String(t.id) === form.leaveTypeId) || null;
  const isHours = type?.unit === 'hour';
  // Any change by the person stops the default type following their most-used one.
  const set = (patch) => { typeTouched.current = true; setForm((f) => ({ ...f, ...patch })); setSubmitError(null); setSiteError(null); setNoteError(null); setSent(null); };

  const picked = Boolean(form.startDate);
  const single = picked && (isHours || form.startDate === form.endDate);
  // Any type can be booked in the past (as before the redesign); one that is
  // not "booked after the fact" then goes to an approver, and the summary says so.
  const startsInPast = picked && form.startDate < today;
  // A one-time exception is approved by the admin booking it: no "an approver confirms" sentence.
  const pastNeedsApprover = startsInPast && !type?.allowPastDated && !exception;
  const valid = Boolean(type && picked && (isHours || (form.endDate && form.endDate >= form.startDate))
    && (!isHours || (form.startTime && form.endTime && form.endTime > form.startTime)));
  // "Which office?" (25 Nov 2026): required for a site visit when booking, and
  // when a change touches the type or the dates (an older booking without one
  // can still have its note changed).
  const onSite = isSiteVisitType(type);
  const siteRequired = onSite && (!original || original.leaveTypeId !== form.leaveTypeId
    || original.startDate !== form.startDate || original.endDate !== form.endDate);
  const siteOk = !siteRequired || siteAnswered(form);
  // QA 12-21 #5: travel time. The trip length starts from a simple preset
  // (30 min when the site is the person's own office, else 1.5 h) until they
  // change it; a travel that does not add up blocks Send.
  const travelPresetMinutes = onSite ? travelPreset({ personOfficeId: me.person?.officeId ?? null, siteOfficeId: form.siteOfficeId, offices: me.offices || [] }) : null;
  // Review: times are the person's own (their zone), and the day bar and the
  // preset follow their shift when known. Booking for someone else, theirs.
  const ownShift = onBehalf ? null : shiftMinutes(me.person?.workStartTime, me.person?.workEndTime);
  const travelZone = zoneWords(me.person?.timezone, { other: onBehalf });
  const shiftEnd = (ownShift || shiftMinutes()).end;
  const shiftStart = (ownShift || shiftMinutes()).start;
  useEffect(() => {
    if (!travelPresetMinutes) return;
    setForm((f) => {
      const t = f.travel || emptyTravel();
      const outStart = minuteToTime(Math.max(0, shiftStart));
      const backStart = minuteToTime(Math.max(0, shiftEnd - travelPresetMinutes));
      if (t.touched || (t.outMinutes === travelPresetMinutes && t.backMinutes === travelPresetMinutes && t.backStart === backStart && t.outStart === outStart)) return f;
      return { ...f, travel: { ...t, outStart, outMinutes: travelPresetMinutes, backMinutes: travelPresetMinutes, backStart } };
    });
  }, [travelPresetMinutes, shiftStart, shiftEnd]);
  const travelIssue = onSite && picked ? travelProblem(form.travel, { single: isHours || form.startDate === form.endDate }) : null;
  const travelWords = onSite ? travelSummary(form.travel, {
    startDate: form.startDate || null,
    endDate: (isHours ? form.startDate : form.endDate) || null,
    isWorkday: (key) => { const d = parseDay(key); return d.getDay() >= 1 && d.getDay() <= 5 && !holidaySet.has(key); },
  }) : '';
  const travelPresetNote = onSite && form.travel?.on && !form.travel?.touched
    ? (travelPresetMinutes <= 30 ? `Suggested ${hoursWords(travelPresetMinutes)} each way: the site is your own office. Change it if your trip is different.` : `Suggested ${hoursWords(travelPresetMinutes)} each way. Change it if your trip is different.`)
    : null;
  const body = useMemo(() => (type && picked ? buildRequestBody(form, type) : null), [form, type, picked]);
  const bodyKey = JSON.stringify(body);
  // The dry run does not depend on the place or the note, so typing either does
  // not re-ask it (nor flip the footer back to "Checking…").
  // Booking for someone, it is their check; a one-time exception skips the rules (the reason does not change it).
  // `rulesKey`: the ordinary check for that person and those dates (what an exception would skip).
  const rulesKey = useMemo(() => {
    if (!body) return 'null';
    return JSON.stringify({
      ...Object.fromEntries(Object.entries(body).filter(([k]) => !['siteOfficeId', 'siteLocation', 'note', ...TRAVEL_KEYS].includes(k))),
      ...(onBehalf ? { onBehalfOf: forEmail } : {}),
    });
  }, [body, onBehalf, forEmail]);
  const previewKey = useMemo(() => {
    if (!exception || rulesKey === 'null') return rulesKey;
    return JSON.stringify({ ...JSON.parse(rulesKey), exception: true });
  }, [rulesKey, exception]);
  const originalKey = useMemo(() => {
    if (!original) return null;
    const t = types.find((x) => String(x.id) === original.leaveTypeId);
    return t ? JSON.stringify(buildRequestBody(original, t)) : null;
  }, [original, types]);
  const unchanged = Boolean(editing && originalKey === bodyKey
    && Boolean(original.wantsOutlookEvent) === Boolean(form.wantsOutlookEvent)
    && Boolean(original.wantsAutoReply) === Boolean(form.wantsAutoReply));

  useEffect(() => {
    if (!valid) { setPreview(null); setPreviewError(null); setPreviewing(false); return undefined; }
    const mine = ++seq.current;
    setPreviewing(true);
    const t = setTimeout(() => {
      availabilityAPI.preview({ ...JSON.parse(previewKey), ...(editing ? { requestId: editing.id } : {}) })
        // Each answer remembers the pick it is for, so an older one is never shown for a newer pick.
        .then((res) => { if (mine === seq.current) { setPreview(res?.data ? { ...res.data, forKey: previewKey } : null); setPreviewError(null); } })
        .catch((err) => { if (mine === seq.current) { setPreview(null); setPreviewError(err?.message || 'Could not check this request'); } })
        .finally(() => { if (mine === seq.current) setPreviewing(false); });
    }, 350);
    return () => clearTimeout(t);
  }, [previewKey, valid, editing]);

  // Dec 2026 (UI lead): with the exception ticked, the ordinary check still runs
  // for the same person and dates, so the form can say which rules it skips.
  // Unticked, the footer's own check is that ordinary check.
  const [rulesPreview, setRulesPreview] = useState(null);
  const rulesSeq = useRef(0);
  useEffect(() => {
    if (!exception || !valid) { setRulesPreview(null); return undefined; }
    const mine = ++rulesSeq.current;
    const t = setTimeout(() => {
      availabilityAPI.preview(JSON.parse(rulesKey))
        .then((res) => { if (mine === rulesSeq.current) setRulesPreview(res?.data ? { ...res.data, forKey: rulesKey } : null); })
        .catch((err) => { if (mine === rulesSeq.current) setRulesPreview({ error: err?.message || 'Could not check the rules', forKey: rulesKey }); });
    }, 350);
    return () => clearTimeout(t);
  }, [rulesKey, exception, valid]);

  // The calendar marks the booker's own days; booking for someone else, it marks none.
  const booked = useMemo(
    () => bookedByDay(onBehalf ? NO_REQUESTS : requests, typeById, { excludeId: editing?.id ?? null, holidaySet }),
    [onBehalf, requests, typeById, editing, holidaySet],
  );
  const fresh = valid && preview?.forKey === previewKey ? preview : null;
  // What the rules say for this person and these dates, without the exception.
  const rulesCheck = !onBehalf || !valid ? null
    : exception ? (rulesPreview?.forKey === rulesKey ? rulesPreview : null)
      : fresh;
  const skipsLines = rulesCheck && !rulesCheck.error ? skippedRules(rulesCheck) : null;

  if (!types.length) {
    return <p className="text-sm text-muted-foreground">No leave types are set up yet — ask a Vacation Pulse admin.</p>;
  }

  // ---- 1. What
  const byId = new Map(types.map((t) => [t.id, t]));
  const openVisible = !type || tiles.some((t) => t.id === type.id) ? tiles : [...tiles.slice(0, VISIBLE_TYPES - 1), type];
  const visible = frozenTiles ? frozenTiles.map((id) => byId.get(id)).filter(Boolean) : openVisible;
  const rest = types.filter((t) => !visible.some((v) => v.id === t.id));
  const toggleMore = () => {
    if (moreOpen) { setMoreOpen(false); setFrozenTiles(null); return; }
    setFrozenTiles(openVisible.map((t) => t.id));
    setMoreOpen(true);
  };
  const chooseType = (t) => {
    typeTouched.current = true;
    const patch = { leaveTypeId: String(t.id) };
    // An hours type is one day: a range keeps its first day.
    if (t.unit === 'hour' && form.startDate && form.endDate !== form.startDate) Object.assign(patch, { endDate: form.startDate, open: false });
    if (!t.allowHalfDays) patch.dayPart = 'full';
    set(patch);
  };

  const tileInner = (t, on, hintId) => (
    <>
      <TypeGlyph type={t} className="h-6 w-6 sm:max-xl:h-5 sm:max-xl:w-5" />
      <span className="min-w-0 flex-1 leading-tight">
        <span className={on ? 'font-medium' : ''}>{t.name}</span>
        {t.description && <span id={hintId} className="mt-0.5 block text-xs text-muted-foreground">{t.description}</span>}
      </span>
      <ColorSwatch color={t.color} />
    </>
  );
  const tileClass = (on) => `flex min-h-[2.75rem] min-w-0 cursor-pointer items-center gap-2.5 rounded-md border px-2.5 py-2 text-left text-sm sm:max-xl:gap-1.5 sm:max-xl:px-2 ${on
    ? 'border-primary bg-primary/5 text-foreground dark:bg-primary/15'
    : 'border-border text-foreground/85 hover:bg-muted'}`;

  // The four tiles: one radio group (arrow keys move within it).
  const tile = (t) => {
    const on = String(t.id) === form.leaveTypeId;
    const hintId = t.description ? `bt-${uid}-type-${t.id}-hint` : undefined;
    return (
      <label key={t.id} className={`${tileClass(on)} has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring`}>
        <input
          type="radio"
          name={ids.radio}
          value={String(t.id)}
          checked={on}
          onChange={() => chooseType(t)}
          aria-label={t.name}
          aria-describedby={hintId}
          className="sr-only"
        />
        {tileInner(t, on, hintId)}
      </label>
    );
  };
  // More types: toggle buttons of their own, each reached with Tab; the group stays open after a pick.
  const moreTile = (t) => {
    const on = String(t.id) === form.leaveTypeId;
    const hintId = t.description ? `bt-${uid}-more-${t.id}-hint` : undefined;
    return (
      <button key={t.id} type="button" className={`tp-focus-ring ${tileClass(on)}`} aria-pressed={on} aria-label={t.name} aria-describedby={hintId} onClick={() => chooseType(t)}>
        {tileInner(t, on, hintId)}
      </button>
    );
  };

  // ---- 2. When
  const sel = { start: form.startDate || null, end: form.endDate || null, open: form.open };
  // A range keeps its part of the day: half days on a range are allowed (each day a morning, say).
  const applyPick = (p) => set({ startDate: p.start, endDate: p.end, open: p.open });
  const onPick = (key) => applyPick(pickDay(sel, key, { single: isHours }));
  const quick = [
    { label: 'Today', run: () => applyPick({ start: today, end: today, open: !isHours }) },
    { label: 'Tomorrow', run: () => { const k = tomorrowKey(today, holidaySet); applyPick({ start: k, end: k, open: !isHours }); } },
    ...(isHours ? [] : [{ label: 'Next week', run: () => { const r = nextWeekRange(today); applyPick({ start: r.start, end: r.end, open: false }); } }]),
  ];
  const showDayPart = picked && !isHours && Boolean(type?.allowHalfDays);
  const half = type?.allowHalfDays && (form.dayPart === 'am' || form.dayPart === 'pm') ? form.dayPart : null;
  // The count: the server's once its check for this pick is back (it knows the
  // person's own working week), else weekends and holidays skipped here.
  const localDays = picked && !isHours ? countWorkingDays(form.startDate, form.endDate, holidaySet) * (half ? 0.5 : 1) : 0;
  const dayCount = fresh && !isHours && fresh.days != null ? Number(fresh.days) : localDays;
  const countWords = dayCount === 0 ? 'no working days' : `${trimNum(dayCount)} working ${dayCount === 1 ? 'day' : 'days'}`;
  const halfWords = half ? (single ? (half === 'am' ? 'morning' : 'afternoon') : (half === 'am' ? 'mornings' : 'afternoons')) : null;
  const amountWords = !picked ? '' : isHours
    ? (form.startTime && form.endTime && form.endTime > form.startTime ? `${fmtMinute(timeToMinute(form.startTime))}–${fmtMinute(timeToMinute(form.endTime))}` : 'pick the hours')
    : single && halfWords ? halfWords
      : [countWords, halfWords].filter(Boolean).join(SEP);
  const extendHint = picked && form.open && single && !isHours ? 'tap another day for a range' : null;
  const dates = picked ? rangeWords(form.startDate, isHours ? form.startDate : form.endDate, { today }) : '';
  // The dot stays with the words before it (no-break space), so a wrapped summary never starts a line with "·".
  const summary = picked ? [dates, amountWords, extendHint].filter(Boolean).join(SEP) : '';
  const spoken = picked ? [rangeWords(form.startDate, isHours ? form.startDate : form.endDate, { today, joiner: ' to ' }), amountWords.replace(SEP, ', '), extendHint, pastNeedsApprover ? PAST_SENTENCE : null].filter(Boolean).join(', ') : '';

  // ---- Footer
  const refused = fresh?.outcome === 'refused';
  const stays = type?.availability === 'WFH' || type?.availability === 'ONSITE';
  // Booking for someone else, their name is on the heading and the button (UI lead, Dec 2026):
  // booking for the wrong person should be hard.
  const forFirst = forName ? String(forName).trim().split(/\s+/)[0] : null;
  const submitLabel = editing
    ? (fresh?.outcome === 'approved' ? 'Save changes' : 'Send changes for approval')
    : onBehalf ? (exception ? `Book exception for ${forFirst}` : `Book for ${forFirst}`)
      : 'Send request';
  const waitingOn = (editing?.waitingOn || []).map((p) => p.name || p.email).filter(Boolean);

  const submit = async (e) => {
    e.preventDefault();
    if (!valid || saving || unchanged || travelIssue) return;
    if (!siteOk) {
      const other = form.siteOfficeId === OTHER_SITE;
      setSiteError(other ? 'Say which site you are visiting' : 'Pick which office the site visit is at');
      // Focus the control the error is about, as for the note.
      formRef.current?.querySelector(`[data-testid="site-office-field"] ${other ? 'input' : 'select'}`)?.focus?.();
      return;
    }
    if (type?.requiresNote && !form.note.trim()) {
      setNoteError(`${type.name} needs a note`);
      document.getElementById(ids.note)?.focus?.();
      return;
    }
    if (exception) {
      const n = exceptionReason.trim().length;
      if (n < EXCEPTION_REASON_MIN || n > EXCEPTION_REASON_MAX) {
        setReasonError(n < EXCEPTION_REASON_MIN ? 'Say why this is an exception (a few words)' : `Keep it to ${EXCEPTION_REASON_MAX} characters`);
        document.getElementById(ids.reason)?.focus?.();
        return;
      }
    }
    setSaving(true);
    setSubmitError(null);
    // "Add to my Outlook calendar" / "my automatic reply" are the booker's own; not offered for someone else.
    const extras = onBehalf ? {} : {
      ...(me.settings?.outlookEventsEnabled ? { wantsOutlookEvent: form.wantsOutlookEvent } : {}),
      ...(me.settings?.autoRepliesEnabled ? { wantsAutoReply: form.wantsAutoReply } : {}),
    };
    try {
      const res = editing
        ? await availabilityAPI.updateRequest(editing.id, { ...body, ...extras })
        : await availabilityAPI.createRequest(bookingBody({ ...body, ...extras }, { forEmail: onBehalf ? forEmail : '', exception, reason: exceptionReason }));
      const status = res?.data?.status;
      const forWords = onBehalf ? ` for ${forName}` : '';
      const approvers = onBehalf ? 'their approvers' : 'your approvers';
      if (editing) toast?.(status === 'approved' ? `${type.name} changed and approved` : 'Your changes went to your approvers');
      else if (exception) toast?.(`${type.name} booked${forWords} as a one-time exception`);
      else toast?.(status === 'approved' ? `${type.name} booked${forWords} and approved` : `${type.name}${forWords} sent to ${approvers}`);
      if (!editing) {
        const what = `${leaveLabel(type.name, sitePlace(siteBody(form, type), me.offices))}${forWords}, ${rangeWords(form.startDate, body.endDate, { today })}`;
        setForm(emptyForm(type.id));
        // An exception is one-time: the next booking starts as an ordinary one.
        setExceptionOn(false);
        setExceptionReason('');
        setSent({
          text: exception ? `${what}: approved as a one-time exception.`
            : status === 'approved' ? `${what}: booked and approved.` : `${what}: sent to ${approvers}.`,
        });
      }
      setPreview(null);
      onBooked?.(res?.data);
    } catch (err) {
      setSubmitError(err?.message || (editing ? 'Could not save your changes' : 'Could not book this time'));
    } finally {
      setSaving(false);
    }
  };

  // "Site visit · Kelowna · 3 h travel, no tickets".
  const typeName = [leaveLabel(type?.name, onSite ? sitePlace(siteBody(form, type), me.offices) : null), travelWords].filter(Boolean).join(SEP);
  let status;
  let statusWords = '';
  if (editing && unchanged) { statusWords = 'Change the type, dates, place or note to save.'; status = <span className="text-sm text-muted-foreground">{statusWords}</span>; }
  else if (!type) { statusWords = "Pick what you're booking"; status = <span className="text-sm text-muted-foreground" data-testid="booking-pick-type">{statusWords}</span>; }
  else if (!picked) {
    statusWords = sent ? sent.text : '';
    status = sent
      ? <span className="flex items-start gap-1.5 text-sm text-foreground" data-testid="booking-sent"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-300" aria-hidden="true" />{sent.text}</span>
      : <span className="text-sm text-muted-foreground" data-testid="booking-pick-first">Pick a day to continue</span>;
  } else if (!valid) { statusWords = 'Pick a start and an end time'; status = <span className="text-sm text-muted-foreground">{statusWords}</span>; }
  else if (fresh) {
    const look = verdictLook(fresh, Boolean(editing), onBehalf);
    statusWords = fresh.outcome === 'refused' ? look.text : `${verdictAmount(fresh, type?.unit)} · ${typeName} · ${look.text}`;
    status = <RequestCheck preview={fresh} unit={type?.unit} typeName={typeName} editing={Boolean(editing)} hideReason={pastNeedsApprover ? PAST_SENTENCE : null} forOther={onBehalf} />;
  } else if (previewing) status = <span className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />Checking…</span>;
  // One polite live region for the whole card: the pick, then what the check says (or the confirmation).
  const live = [spoken, statusWords].filter(Boolean).join('. ');

  return (
    <form
      ref={formRef}
      onSubmit={submit}
      noValidate
      // The sticky footer never covers the field in focus.
      className="space-y-5 [&_input]:scroll-mb-28 [&_select]:scroll-mb-28 [&_textarea]:scroll-mb-28 [&_td]:scroll-mb-28 [&_button]:scroll-mb-28"
      aria-label={editing ? 'Change your request' : onBehalf ? `Book time away for ${forName}` : 'Book time away'}
      data-booking-form="true"
      data-editing={editing ? 'true' : undefined}
    >
      {editing ? (
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Pencil className="h-4 w-4 text-primary" aria-hidden="true" />Change your request
          </h2>
          <p className="text-xs text-muted-foreground">
            Now: {leaveLabel(types.find((t) => t.id === editing.leaveTypeId)?.name, sitePlace(editing, me.offices))}, {requestWords(editing, { today })}
            {waitingOn.length > 0 && ` · waiting for ${waitingOn.join(' or ')}`}.
            {' '}It stays the same request; the rules check it again and your approvers see what changed.
          </p>
        </div>
      ) : onBehalf ? (
        <h2 className="text-base font-semibold text-foreground" data-testid="booking-heading">
          Booking for <span className="text-primary">{forName}</span>
        </h2>
      ) : (
        <h2 className="text-base font-semibold text-foreground" data-testid="booking-heading">Book time away</h2>
      )}

      {/* Dec 2026: an admin books for someone on their team, and may make it a one-time exception. */}
      {bookable.length > 0 && (
        <div className="space-y-2.5" data-testid="book-for">
          <div className="grid min-w-0 gap-1 text-sm sm:max-w-sm">
            <label htmlFor={ids.forWhom} className="text-xs font-medium text-muted-foreground">Booking for</label>
            <select
              id={ids.forWhom}
              className={INPUT}
              value={onBehalf ? forEmail : ''}
              onChange={(e) => {
                setForEmail(e.target.value);
                // A different person starts over: the exception and its reason are about one person (review, Dec 2026).
                setExceptionOn(false);
                setExceptionReason('');
                setReasonError(null);
                setSubmitError(null);
                setSent(null);
              }}
            >
              <option value="">Myself</option>
              {bookable.map((p) => <option key={p.email} value={p.email}>{p.name || p.email}</option>)}
            </select>
          </div>
          {onBehalf && (
            <div className="space-y-2">
              <div className="flex items-start gap-2.5 text-sm text-foreground">
                <input
                  id={ids.exception}
                  type="checkbox"
                  className="tp-focus-ring mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-input accent-primary"
                  checked={exceptionOn}
                  onChange={(e) => { setExceptionOn(e.target.checked); setReasonError(null); setSubmitError(null); setSent(null); }}
                  aria-describedby={`${ids.exceptionHint} ${ids.skips}`}
                />
                <span className="min-w-0">
                  <label htmlFor={ids.exception} className="cursor-pointer font-medium">One-time exception</label>
                  <span id={ids.exceptionHint} className="block text-xs text-muted-foreground">
                    Skips the rules and doesn&apos;t count toward office limits. Approved straight away in your name.
                    {type?.tracksBalance && ' Days still come off their balance.'}
                  </span>
                  {/* What it would skip for this person and these dates, in plain words (the ordinary check). */}
                  <span id={ids.skips} className="mt-1 block space-y-0.5 text-xs" data-testid="exception-skips" aria-live="polite">
                    {!valid ? (
                      exceptionOn && <span className="block text-muted-foreground">Pick the days to see which rules it skips.</span>
                    ) : !rulesCheck ? (
                      <span className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />Checking the rules…</span>
                    ) : rulesCheck.error ? (
                      <span className="block text-muted-foreground">{rulesCheck.error}</span>
                    ) : skipsLines.length === 0 ? (
                      <span className="block text-muted-foreground">No rule stops this booking; it doesn&apos;t need an exception.</span>
                    ) : (
                      skipsLines.map((line) => (
                        <span key={line} className="block text-foreground/85"><span className="font-medium">Skips:</span> {line}</span>
                      ))
                    )}
                  </span>
                </span>
              </div>
              {exceptionOn && (
                <div className="grid min-w-0 gap-1 pl-[1.625rem] text-sm animate-fadeIn">
                  <label htmlFor={ids.reason} className="text-xs font-medium text-muted-foreground">Why the exception (required)</label>
                  <textarea
                    id={ids.reason}
                    rows={2}
                    className={`${TEXTAREA}${reasonError ? ' border-destructive' : ''}`}
                    value={exceptionReason}
                    onChange={(e) => { setExceptionReason(e.target.value); setReasonError(null); }}
                    maxLength={EXCEPTION_REASON_MAX}
                    placeholder="For example: fixed holiday stretch, agreed with their manager"
                    aria-required="true"
                    aria-invalid={reasonError ? true : undefined}
                    aria-describedby={reasonError ? ids.reasonError : undefined}
                  />
                  {reasonError && <p id={ids.reasonError} role="alert" className="text-xs text-destructive">{reasonError}</p>}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 1. What */}
      <fieldset className="min-w-0 space-y-2">
        <legend id={ids.what} className={`${STEP} mb-2`}>1. What</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="type-tiles">
          {visible.map((t) => tile(t))}
        </div>
        {rest.length > 0 && (
          <button
            type="button"
            className={`${BTN_LINK} -ml-2 text-xs`}
            onClick={toggleMore}
            aria-expanded={moreOpen}
            aria-controls={moreOpen ? ids.more : undefined}
          >
            {moreOpen ? 'Fewer types' : `More types (${rest.length})`}
            <ChevronDown className={`h-3.5 w-3.5 ${moreOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
        )}
        {moreOpen && rest.length > 0 && (
          <div id={ids.more} role="group" aria-label="More types" className="grid grid-cols-2 gap-2 animate-fadeIn sm:grid-cols-4" data-testid="more-types">
            {rest.map((t) => moreTile(t))}
          </div>
        )}
        {stays && <p className="text-xs text-muted-foreground">Shows on the team calendar; you stay available.</p>}
      </fieldset>

      {onSite && (
        <SiteOfficeField
          offices={me.offices || []}
          value={form.siteOfficeId}
          location={form.siteLocation}
          onChange={set}
          required={siteRequired}
          keepOfficeId={editing?.siteOfficeId ?? null}
          error={siteError}
          step={2}
        />
      )}

      {/* 2. When */}
      <fieldset className="min-w-0 space-y-3" aria-labelledby={ids.when}>
        {/* The shortcuts sit at the right of the step's line (QA 11-26 #1 mockup). */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          <p className="text-xs text-muted-foreground">
            <span id={ids.when} className={STEP}>{onSite ? 3 : 2}. When</span>
            <span> — {isHours ? 'tap a day' : 'tap a day, or tap two days for a range'}</span>
          </p>
          <span className="flex flex-wrap items-center gap-1.5">
            {quick.map((q) => (
              <button key={q.label} type="button" className={QUICK_BTN} onClick={q.run}>{q.label}</button>
            ))}
          </span>
        </div>

        {/* QA 11-26 #1: the month runs across the card (seven equal columns), with modest
            rows, kept smaller than the earlier oversized calendar; the day part, hours
            and the summary sit under it. */}
        <div className="space-y-3" data-testid="when-layout">
          <div className="w-full rounded-lg border border-border/70 p-2 sm:px-3 sm:py-2.5" data-testid="when-calendar">
            <MonthPicker
              start={sel.start}
              end={isHours ? sel.start : sel.end}
              onPick={onPick}
              today={today}
              holidays={holidays || {}}
              booked={booked}
              labelledBy={ids.when}
              single={isHours}
            />
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 empty:hidden">
            {showDayPart && (
              <div role="radiogroup" aria-label="Part of the day" className="inline-flex rounded-md border border-input p-0.5">
                {DAY_PARTS.map((p) => {
                  const on = form.dayPart === p.value;
                  return (
                    <label key={p.value} className={`cursor-pointer whitespace-nowrap rounded-md px-2 py-1.5 text-xs font-medium xl:px-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${on ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
                      <input type="radio" name={`dayPart-${uid}`} value={p.value} checked={on} onChange={() => set({ dayPart: p.value })} className="sr-only" />
                      {p.label}
                    </label>
                  );
                })}
              </div>
            )}

            {isHours && picked && (
              <div className="grid w-full max-w-xs grid-cols-2 gap-2">
                <Field label="From">
                  <input type="time" className={INPUT} value={form.startTime} onChange={(e) => set({ startTime: e.target.value })} aria-label="Start time" />
                </Field>
                <Field label="To">
                  <input type="time" className={INPUT} value={form.endTime} onChange={(e) => set({ endTime: e.target.value })} aria-label="End time" />
                </Field>
              </div>
            )}

            {picked && (
              <div className="min-w-0 flex-1 basis-60 space-y-0.5" aria-hidden="true">
                <p className="text-balance text-sm font-medium text-foreground" data-testid="pick-summary">{summary}</p>
                {pastNeedsApprover && (
                  <p className="flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="pick-past">
                    <Clock3 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{PAST_SENTENCE}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
        {/* The spoken words of the pick, for the live region below; hidden so it is never read twice. */}
        <p hidden data-testid="pick-spoken">{spoken}</p>
      </fieldset>

      {/* QA 12-21 #5: 4. Travel time, for a site visit. */}
      {onSite && (
        <TravelTimeStep
          step={4}
          travel={form.travel || emptyTravel()}
          onChange={(travel) => set({ travel })}
          startDate={form.startDate}
          endDate={isHours ? form.startDate : form.endDate}
          presetNote={travelPresetNote}
          zone={travelZone}
          shift={ownShift}
        />
      )}

      {/* 3. Note (5 for a site visit) */}
      <div className="grid min-w-0 gap-1.5 text-sm">
        <label htmlFor={ids.note} className="text-xs text-muted-foreground">
          <span className={STEP}>{onSite ? 5 : 3}. Note</span> {type?.requiresNote ? '(required)' : '(optional)'}
        </label>
        <textarea
          id={ids.note}
          rows={2}
          className={`${TEXTAREA}${noteError ? ' border-destructive' : ''}`}
          value={form.note}
          onChange={(e) => set({ note: e.target.value })}
          maxLength={1000}
          placeholder={type?.requiresNote ? 'Why you need it' : 'Anything your approver should know'}
          aria-required={type?.requiresNote || undefined}
          aria-invalid={noteError ? true : undefined}
          aria-describedby={noteError ? ids.noteError : undefined}
        />
        {noteError && <p id={ids.noteError} role="alert" className="text-xs text-red-700 dark:text-red-300">{noteError}</p>}
      </div>

      {!onBehalf && (me.settings?.outlookEventsEnabled || me.settings?.autoRepliesEnabled) && (
        <div className="space-y-1.5">
          {me.settings.outlookEventsEnabled && (
            <Toggle checked={form.wantsOutlookEvent} onChange={(v) => set({ wantsOutlookEvent: v })} label="Add to my Outlook calendar" />
          )}
          {me.settings.autoRepliesEnabled && !isHours && (
            <Toggle checked={form.wantsAutoReply} onChange={(v) => set({ wantsAutoReply: v })} label="Set my automatic reply" hint="Turned on for the dates away and off when you are back." />
          )}
        </div>
      )}

      {notice && (
        <p className="flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{notice}
        </p>
      )}
      {previewError && <p className="text-xs text-red-700 dark:text-red-300">{previewError}</p>}
      <ErrorNote>{submitError}</ErrorNote>

      <p className="sr-only" aria-live="polite" data-testid="booking-live">{live}</p>

      {/* The footer stays reachable on a phone: sticky above the tab bar and the safe area.
          `!-mb-4`: the form's space-y would zero the bottom margin, leaving a gap under the footer. */}
      <div
        className="sticky bottom-[calc(3.25rem_+_env(safe-area-inset-bottom))] z-10 -mx-4 !-mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-b-xl border-t border-border bg-card px-4 py-3 md:bottom-0"
        data-testid="booking-footer"
      >
        <div className="min-w-0 flex-1 basis-56">{status}</div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {editing && (
            <button type="button" className={BTN_QUIET} onClick={() => onStopEditing?.()} disabled={saving}>Keep it as it was</button>
          )}
          <button type="submit" className={`${BTN_PRIMARY} h-10 px-4`} disabled={!valid || saving || refused || unchanged || Boolean(travelIssue)}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {submitLabel}
          </button>
        </div>
      </div>
    </form>
  );
}

/** The booking card, by the name the redesign uses. */
export { BookTimeForm as BookTimeCard };
