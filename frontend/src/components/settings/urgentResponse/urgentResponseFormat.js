import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';

// Urgent response: labels, validation and formatters shared by the tabs
// (plans/URGENT_RESPONSE_PLAN.md). Times are shown in the workspace time zone.

export const MODE_INFO = {
  off: { tone: 'grey', label: 'Off', hint: 'Nothing happens.' },
  // The stored value is 'observe'; the word people see is Shadow (2 Oct 2026).
  observe: { tone: 'amber', label: 'Shadow', hint: 'Every rule is worked out and recorded in the Log. No ticket moves and nobody is told.' },
  live: { tone: 'green', label: 'Live', hint: 'Tickets are redirected, moved and people are told.' },
};
export const MODES = ['off', 'observe', 'live'];

export const PRIORITY_LABEL = { 4: 'Urgent', 3: 'High' };

export const LAYER_LABEL = {
  assign: 'When assigning',
  raise: 'When it becomes urgent',
  clock: 'If nobody touches it',
  on_call: 'On-call',
  undo: 'Undo',
};

/** The 30-day counts under the step that made them, in the order a ticket meets them. */
export const STAT_GROUPS = [
  { layer: 'assign', label: LAYER_LABEL.assign, rows: [
    ['redirected', 'Given to someone at work instead'],
    ['held', 'Left because nobody was at work'],
  ] },
  { layer: 'raise', label: LAYER_LABEL.raise, rows: [
    ['raiseMoved', 'Moved to someone at work'],
    ['toldOwnerAway', 'Owner away, people told'],
  ] },
  { layer: 'clock', label: LAYER_LABEL.clock, rows: [
    ['teamTold', 'People told'],
    ['clockMoved', 'Moved to someone at work'],
    ['coordinator', 'Sent to the coordinator'],
  ] },
  { layer: 'other', label: 'Also', rows: [
    ['onCallAssigned', 'Given to the on-call person'],
    ['undone', 'Undone'],
  ] },
];

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** How the next owner is picked: fixed, shown read-only. */
export const PICK_STEPS = [
  'At work now and not on leave.',
  'Has the skill for the ticket’s category: the subcategory first, then the category.',
  'Has the fewest open tickets.',
  'Was given a ticket least recently.',
];

// ---------------------------------------------------------------- rules draft

export const RULE_KEYS = [
  'assignEnabled', 'assignPriorities', 'assignGraceMinutes', 'assignMinShiftLeftMinutes',
  'raiseEnabled', 'raisePriorities', 'raiseManualAction',
  'clockEnabled', 'clockPriorities', 'clockNotifyMinutes', 'clockMoveMinutes',
  'notifyAudience', 'notifyTechnicianIds', 'notifyChannels',
  'nobodyMode', 'nobodyContactTechnicianId',
  'coordinatorTechnicianId', 'maxMoves',
  // QA 12-21: "I'm on it", the owner-view sensor and the after-hours on-call page.
  'ackEnabled', 'ownerViewAcks', 'afterHoursAutoPage',
];

/**
 * QA 12-21: settings a newer server sends. The Rules tab shows their switches
 * only when the settings carry them, and the draft only holds them then, so an
 * older server is never sent a field it does not know.
 */
export const OPTIONAL_RULE_DEFAULTS = { ackEnabled: true, ownerViewAcks: false, afterHoursAutoPage: false };
const has = (s, key) => Boolean(s) && Object.prototype.hasOwnProperty.call(s, key) && s[key] !== undefined && s[key] !== null;

const sortedPriorities = (list) => [...new Set((Array.isArray(list) ? list : []).map(Number))].filter((p) => PRIORITY_LABEL[p]).sort((a, b) => b - a);

/** The part of the settings the Rules tab edits, in a stable shape so drafts compare cleanly. */
export function pickRules(s = {}) {
  s = s || {};
  const optional = {};
  Object.entries(OPTIONAL_RULE_DEFAULTS).forEach(([key, fallback]) => {
    if (has(s, key)) optional[key] = fallback ? s[key] !== false : s[key] === true;
  });
  return {
    assignEnabled: s.assignEnabled !== false,
    assignPriorities: sortedPriorities(s.assignPriorities ?? [4, 3]),
    assignGraceMinutes: s.assignGraceMinutes ?? 30,
    assignMinShiftLeftMinutes: s.assignMinShiftLeftMinutes ?? 30,
    raiseEnabled: s.raiseEnabled !== false,
    raisePriorities: sortedPriorities(s.raisePriorities ?? [4]),
    raiseManualAction: s.raiseManualAction === 'move' ? 'move' : 'notify',
    clockEnabled: s.clockEnabled !== false,
    clockPriorities: sortedPriorities(s.clockPriorities ?? [4]),
    clockNotifyMinutes: s.clockNotifyMinutes ?? 15,
    clockMoveMinutes: s.clockMoveMinutes ?? 30,
    notifyAudience: ['on_shift', 'group', 'named'].includes(s.notifyAudience) ? s.notifyAudience : 'on_shift',
    notifyTechnicianIds: [...new Set((s.notifyTechnicianIds || []).map(Number))],
    notifyChannels: ['teams', 'email'].filter((c) => (s.notifyChannels ?? ['teams', 'email']).includes(c)),
    nobodyMode: s.nobodyMode === 'on_call' ? 'on_call' : 'hold',
    nobodyContactTechnicianId: s.nobodyContactTechnicianId ?? null,
    coordinatorTechnicianId: s.coordinatorTechnicianId ?? null,
    maxMoves: s.maxMoves ?? 2,
    ...optional,
  };
}

// ---------------------------------------------------------------- workspace coordinators (QA 10-15)

export const MAX_COORDINATORS = 3;
export const COORDINATOR_MODES = ['first_available', 'all'];

/**
 * The workspace coordinators in a stable shape: { technicianIds (up to three,
 * in order), mode }. Without a saved list (an older server, or nothing saved
 * yet) the single coordinator of the settings is the first entry, so nothing
 * set before is lost.
 */
export function pickCoordinators(saved = null, settings = {}) {
  const valid = (list) => [...new Set((Array.isArray(list) ? list : []).map(Number))].filter((n) => Number.isInteger(n) && n > 0);
  if (saved && Array.isArray(saved.technicianIds)) {
    return { technicianIds: valid(saved.technicianIds).slice(0, MAX_COORDINATORS), mode: saved.mode === 'all' ? 'all' : 'first_available' };
  }
  return { technicianIds: valid([settings?.coordinatorTechnicianId]), mode: 'first_available' };
}

export function coordinatorsDirty(draft, saved) {
  return draft.mode !== saved.mode || JSON.stringify(draft.technicianIds) !== JSON.stringify(saved.technicianIds);
}

export function togglePriority(list, priority, on) {
  return sortedPriorities(on ? [...list, priority] : list.filter((p) => p !== priority));
}

/** Only what changed: the PUT is partial and every field sent is a change row. */
export function diffPatch(draft, saved) {
  const patch = {};
  Object.keys(draft).forEach((key) => {
    if (JSON.stringify(draft[key]) !== JSON.stringify(saved[key])) patch[key] = draft[key];
  });
  return patch;
}

const whole = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

/** The three switchable steps, in the order a ticket meets them (the names the Log and the change list use). */
export const RULE_STEPS = [
  { key: 'assign', label: LAYER_LABEL.assign },
  { key: 'raise', label: LAYER_LABEL.raise },
  { key: 'clock', label: LAYER_LABEL.clock },
];

/** Limits of the number fields (the server checks the same ones). */
export const NUMBER_LIMITS = {
  assignGraceMinutes: { min: 0, max: 480 },
  assignMinShiftLeftMinutes: { min: 0, max: 240 },
  clockNotifyMinutes: { min: 1, max: 480 },
  clockMoveMinutes: { min: 1, max: 480 },
  maxMoves: { min: 0, max: 10 },
};

/**
 * The priorities shared by all three steps: { 4: true|false|'mixed', 3: … }.
 * 'mixed' = some steps act on it and some do not.
 */
export function sharedPriorities(d) {
  const out = {};
  [4, 3].forEach((p) => {
    const on = RULE_STEPS.filter(({ key }) => (d[`${key}Priorities`] || []).includes(p)).length;
    out[p] = on === RULE_STEPS.length ? true : on === 0 ? false : 'mixed';
  });
  return out;
}

/** Tick or untick a priority for every step at once. */
export function setPriorityEverywhere(d, priority, on) {
  const patch = {};
  RULE_STEPS.forEach(({ key }) => { patch[`${key}Priorities`] = togglePriority(d[`${key}Priorities`] || [], priority, on); });
  return patch;
}

export const stepsDiffer = (d) => new Set(RULE_STEPS.map(({ key }) => JSON.stringify(d[`${key}Priorities`] || []))).size > 1;

/**
 * QA 12-21 (the mockup's "Applies to"): Urgent always, and High by one
 * choice. Each choice is a fixed set of the three per-step lists, so the save
 * payload is the same per-step priorities as before:
 *   assign: High when assigning only (assign [4,3], raise [4], clock [4]);
 *   all:    High in every step ([4,3] × 3);
 *   none:   High never ([4] × 3).
 * Lists saved some other way (by an older page, or the API) read 'custom' and
 * are kept as they are until one of the three is picked.
 */
export const HIGH_SCOPES = [
  { value: 'assign', label: 'when assigning only' },
  { value: 'all', label: 'always' },
  { value: 'none', label: 'never' },
];

export function highScope(d) {
  const has4 = RULE_STEPS.every(({ key }) => (d[`${key}Priorities`] || []).includes(4));
  if (!has4) return 'custom';
  const high = RULE_STEPS.map(({ key }) => (d[`${key}Priorities`] || []).includes(3));
  if (high.every(Boolean)) return 'all';
  if (high.every((h) => !h)) return 'none';
  if (high[0] && !high[1] && !high[2]) return 'assign';
  return 'custom';
}

/** The three per-step lists for a High choice (Urgent stays in every step). */
export function setHighScope(scope) {
  if (!HIGH_SCOPES.some((s) => s.value === scope)) return {};
  const withHigh = (on) => (on ? [4, 3] : [4]);
  return {
    assignPriorities: withHigh(scope !== 'none'),
    raisePriorities: withHigh(scope === 'all'),
    clockPriorities: withHigh(scope === 'all'),
  };
}

// ---------------------------------------------------------------- "In plain words"

const andList = (items, word = 'and') => (items.length <= 1 ? items[0] || '' : `${items.slice(0, -1).join(', ')} ${word} ${items[items.length - 1]}`);
const priorityWords = (list, word = 'and') => andList(sortedPriorities(list).map((p) => PRIORITY_LABEL[p]), word);
const capital = (text) => (text ? text[0].toUpperCase() + text.slice(1) : text);
/** A number from the form, or "…" while the field is half typed. */
const shown = (v) => (Number.isInteger(v) ? String(v) : '…');

/** Who gets the notices, and the verb that goes with them ("the people at work are told"). */
export function audienceWords(d, techById = new Map()) {
  if (d.notifyAudience === 'group') return { who: 'the ticket’s group', verb: 'is' };
  if (d.notifyAudience === 'named') {
    const names = (d.notifyTechnicianIds || []).map((id) => techById.get(Number(id))?.name).filter(Boolean);
    if (!names.length) return { who: 'the named people', verb: 'are' };
    if (names.length > 3) return { who: `${names.length} named people`, verb: 'are' };
    return { who: andList(names), verb: names.length === 1 ? 'is' : 'are' };
  }
  return { who: 'the people at work', verb: 'are' };
}

/**
 * The Rules form read back as short sentences, one per question, from the
 * draft (so it always uses the numbers on screen). Pure: the "In plain words"
 * panel and each section's "What this means" line both come from here.
 */
export function rulesInPlainWords(d, { techById = new Map(), teamsEnabled = true } = {}) {
  const aud = audienceWords(d, techById);
  const out = {};

  // Which tickets
  const lists = RULE_STEPS.map(({ key }) => sortedPriorities(d[`${key}Priorities`]));
  if (lists.every((l) => !l.length)) out.priorities = 'No ticket counts as urgent yet: tick Urgent or High.';
  else if (!stepsDiffer(d)) out.priorities = `Every step acts on ${priorityWords(lists[0])} tickets${lists[0].length === 1 ? ' only' : ''}.`;
  else {
    out.priorities = [4, 3].map((p) => {
      const steps = RULE_STEPS.filter((_, i) => lists[i].includes(p)).map(({ label }) => label.toLowerCase());
      const where = steps.length === RULE_STEPS.length ? 'every step' : steps.length ? `${andList(steps)} only` : 'no step';
      return `${PRIORITY_LABEL[p]} tickets: ${where}.`;
    }).join(' ');
  }

  // Which steps can act at all (on, and with a priority ticked).
  const assignOn = d.assignEnabled && d.assignPriorities.length > 0;
  const raiseOn = d.raiseEnabled && d.raisePriorities.length > 0;
  const clockOn = d.clockEnabled && d.clockPriorities.length > 0;
  const anyOn = assignOn || raiseOn || clockOn;

  // How people are told: nothing that can be sent means every "is told" is only "would be told".
  const channels = (d.notifyChannels || []).filter((c) => c === 'email' || (c === 'teams' && teamsEnabled));
  const canTell = channels.length > 0;
  const told = (who, verb) => (canTell ? `${who} ${verb} told` : `${who} would be told, but no way to tell them is ticked`);

  // Who counts as at work (all three steps), and the shift left a new owner needs (assigning and raising).
  const grace = d.assignGraceMinutes;
  const left = d.assignMinShiftLeftMinutes;
  const atWorkWords = grace === 0 ? 'at work right now' : `at work now or starting within ${shown(grace)} min`;
  const leftWords = left === 0 ? '' : `, with at least ${shown(left)} minutes of shift left`;
  if (!anyOn) out.atWork = 'No step is on, so this is not used.';
  else {
    const usesLeft = assignOn || raiseOn;
    out.atWork = `Someone counts as at work when they are ${atWorkWords}.${usesLeft
      ? (left === 0 ? ' A new owner needs no minimum of shift left.' : ` A new owner also needs at least ${shown(left)} minutes of their shift left.`)
      : ''}`;
  }

  // Who can be given one
  out.assign = assignOn
    ? `${priorityWords(d.assignPriorities)} tickets only go to someone ${atWorkWords}${leftWords}.`
    : 'Urgent tickets are assigned as usual, even to someone who is away.';

  // Nobody at work: only used by a step that is on.
  const lead = assignOn ? 'if nobody is, ' : 'if nobody is at work, ';
  const contact = d.nobodyContactTechnicianId ? (techById.get(Number(d.nobodyContactTechnicianId))?.name || 'the person chosen') : null;
  if (!anyOn) out.nobody = 'No step is on, so nobody is told or moved.';
  else if (d.nobodyMode === 'on_call') {
    out.nobody = capital(`${lead}the on-call person gets it and is texted.`)
      + (contact ? ` If they are on leave with no cover, ${told(contact, 'is')}.` : '');
  } else if (contact) out.nobody = capital(`${lead}it stays with its owner and ${told(contact, 'is')}.`);
  else out.nobody = capital(`${lead}it stays with its owner until someone is at work. Nobody is told.`);

  // Owner away when it becomes urgent
  if (raiseOn) {
    const tail = d.raiseManualAction === 'move'
      ? ', even if a person picked that owner.'
      : `, unless a person picked that owner: then ${told(aud.who, aud.verb)} instead.`;
    out.raise = `When a ticket becomes ${priorityWords(d.raisePriorities, 'or')} and its owner is not ${atWorkWords}, it moves at once to someone who is${leftWords}${tail}`;
  } else {
    out.raise = 'A ticket that becomes urgent stays with its owner, even if they are away.';
  }

  // Nobody touches it
  if (clockOn) {
    const words = priorityWords(d.clockPriorities, 'or');
    const an = /^[AEIOU]/.test(words) ? 'an' : 'a';
    // QA 12-21: the move may come first; the team is told once per ticket, from the first clock start.
    out.clock = d.clockMoveMinutes < d.clockNotifyMinutes
      ? `If ${an} ${words} ticket sits untouched ${shown(d.clockMoveMinutes)} business minutes, it moves to someone at work; if it is still untouched ${shown(d.clockNotifyMinutes)} business minutes after it first became urgent, ${told(aud.who, aud.verb)}, once.`
      : `If ${an} ${words} ticket sits untouched ${shown(d.clockNotifyMinutes)} business minutes, ${told(aud.who, aud.verb)}; after ${shown(d.clockMoveMinutes)} business minutes it moves.`;
    out.moves = d.maxMoves === 0
      ? 'Its first move goes straight to the coordinator.'
      : `After ${shown(d.maxMoves)} ${d.maxMoves === 1 ? 'move' : 'moves'}, it goes to the coordinator, and the clock stops.`;
  } else {
    out.clock = 'Nobody is chased about an untouched urgent ticket.';
    out.moves = 'Tickets only keep moving when “What if nobody touches it?” is on.';
  }

  out.told = canTell
    ? `Notices go by ${andList(channels.map((c) => (c === 'teams' ? 'Teams' : 'e-mail')))}. The requester is never told a ticket moved.`
    : 'Nothing is ticked that can be sent, so nobody is told.';

  out.sentences = [out.assign, out.nobody, out.raise, out.clock, clockOn ? out.moves : null, anyOn ? out.told : null].filter(Boolean);
  return out;
}

/**
 * Review round 2: the number fields that block Save, in page order, so a
 * section that is folded can open and the first one can take focus.
 */
export function invalidFields(d) {
  const bad = Object.entries(NUMBER_LIMITS).filter(([key, { min, max }]) => !whole(d[key], min, max)).map(([key]) => key);
  const order = ['assignGraceMinutes', 'assignMinShiftLeftMinutes', 'clockNotifyMinutes', 'clockMoveMinutes', 'maxMoves'];
  return order.filter((key) => bad.includes(key));
}

/** Plain-word problems that block Save. Empty = good to save. */
export function validateRules(d) {
  const problems = [];
  if (!whole(d.assignGraceMinutes, 0, 480)) problems.push('“Starts within” needs a whole number of minutes from 0 to 480.');
  if (!whole(d.assignMinShiftLeftMinutes, 0, 240)) problems.push('“Minutes of their shift left” needs a whole number from 0 to 240.');
  const notifyOk = whole(d.clockNotifyMinutes, 1, 480);
  const moveOk = whole(d.clockMoveMinutes, 1, 480);
  if (!notifyOk) problems.push('The minutes before people are told need a whole number from 1 to 480.');
  if (!moveOk) problems.push('The minutes before the ticket moves need a whole number from 1 to 480.');
  // QA 12-21: "move after" may now be shorter than "tell after" (the server allows it too).
  RULE_STEPS.forEach(({ key, label }) => {
    if (d[`${key}Enabled`] && !d[`${key}Priorities`].length) problems.push(`“${label}” is on but applies to nothing: tick Urgent or High for it, or switch it off.`);
  });
  if (d.notifyAudience === 'named' && !d.notifyTechnicianIds.length) problems.push('“Named people” needs at least one person.');
  if (!whole(d.maxMoves, 0, 10)) problems.push('The number of moves needs a whole number from 0 to 10.');
  return problems;
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** "With these settings, the last 30 days would have had 12 redirected, 3 moved … (estimate)." */
export function previewSentence(p) {
  if (!p) return '';
  const parts = [
    [p.assign?.redirected, (n) => `${n} redirected`],
    [p.assign?.held, (n) => `${n} left for review`],
    [p.raise?.moved, (n) => `${n} moved`],
    [p.raise?.told, (n) => count(n, 'owner-away notice', 'owner-away notices')],
    [p.clock?.teamTold, (n) => count(n, 'team notice', 'team notices')],
    [p.clock?.moved, (n) => count(n, 'clock move', 'clock moves')],
    [p.clock?.coordinator, (n) => `${n} sent to the coordinator`],
  ].filter(([n]) => Number(n) > 0).map(([n, say]) => say(Number(n)));
  const days = p.days || 30;
  if (!parts.length) return `With these settings, nothing would have happened in the last ${days} days (estimate).`;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `With these settings, the last ${days} days would have had ${list} (estimate).`;
}

// ---------------------------------------------------------------- dates

const zoneOf = (tz) => tz || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const valid = (value) => { const d = new Date(value); return Number.isNaN(d.getTime()) ? null : d; };

/** "Oct 9, 5:00 PM" in the workspace time zone. */
export function fmtWhen(value, tz) {
  const d = value ? valid(value) : null;
  return d ? formatInTimeZone(d, zoneOf(tz), 'MMM d, h:mm a') : '—';
}

/** "Mon 19 Oct, 17:00" in the workspace time zone. */
export function fmtUntil(value, tz) {
  const d = value ? valid(value) : null;
  return d ? formatInTimeZone(d, zoneOf(tz), 'EEE d MMM, HH:mm') : '—';
}

/**
 * "Thu 15 – Mon 19 Oct" (or "Mon 26 Oct – Mon 2 Nov"). An end at midnight
 * belongs to the day before: a cover "to the end of Monday" reads Monday.
 */
export function fmtRange(startsAt, endsAt, tz) {
  const zone = zoneOf(tz);
  const start = valid(startsAt);
  let end = valid(endsAt);
  if (!start || !end) return '—';
  if (formatInTimeZone(end, zone, 'HH:mm') === '00:00' && end > start) end = new Date(end.getTime() - 1);
  const sameMonth = formatInTimeZone(start, zone, 'yyyy-MM') === formatInTimeZone(end, zone, 'yyyy-MM');
  return `${formatInTimeZone(start, zone, sameMonth ? 'EEE d' : 'EEE d MMM')} – ${formatInTimeZone(end, zone, 'EEE d MMM')}`;
}

/** Leave days ('yyyy-MM-dd') as "Thu 15 Oct, Fri 16 Oct" or "Thu 15 Oct – Wed 21 Oct (5 days)". */
export function fmtLeaveDays(days = []) {
  const say = (day) => formatInTimeZone(new Date(`${day}T12:00:00Z`), 'UTC', 'EEE d MMM');
  if (!days.length) return '';
  if (days.length <= 3) return days.map(say).join(', ');
  return `${say(days[0])} – ${say(days[days.length - 1])} (${days.length} days)`;
}

/** An instant as the value of a datetime-local input, in the workspace time zone. */
export function toZonedInput(value, tz) {
  const d = value ? valid(value) : null;
  return d ? formatInTimeZone(d, zoneOf(tz), "yyyy-MM-dd'T'HH:mm") : '';
}

/** A datetime-local value read as workspace time, back to an ISO instant ('' when unreadable). */
export function fromZonedInput(text, tz) {
  if (!text) return '';
  const d = fromZonedTime(text, zoneOf(tz));
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

/**
 * The window a cover (or a request for one) starts with: the leave days when
 * there are any, else the whole week; never before now for a week under way.
 */
export function defaultCoverWindow(week, tz, now = new Date()) {
  const zone = zoneOf(tz);
  let start = valid(week.startsAt);
  let end = valid(week.endsAt);
  const days = week.leaveDays || [];
  if (days.length) {
    const first = fromZonedTime(`${days[0]}T00:00`, zone);
    const lastDay = new Date(`${days[days.length - 1]}T12:00:00Z`);
    lastDay.setUTCDate(lastDay.getUTCDate() + 1);
    const afterLast = fromZonedTime(`${lastDay.toISOString().slice(0, 10)}T00:00`, zone);
    if (first > start) start = first;
    if (afterLast < end) end = afterLast;
  }
  if (now > start && now < end) start = new Date(Math.floor(now.getTime() / 60000) * 60000);
  return { startsAt: start.toISOString(), endsAt: end.toISOString() };
}

// ---------------------------------------------------------------- change history labels

const FIELD_LABEL = {
  mode: 'Mode',
  assignEnabled: 'When assigning',
  assignPriorities: 'When assigning: applies to',
  assignGraceMinutes: 'When assigning: starts within',
  assignMinShiftLeftMinutes: 'When assigning: minutes of shift left',
  raiseEnabled: 'When it becomes urgent',
  raisePriorities: 'When it becomes urgent: applies to',
  raiseManualAction: 'When it becomes urgent: assigned by hand',
  clockEnabled: 'If nobody touches it',
  clockPriorities: 'If nobody touches it: applies to',
  clockNotifyMinutes: 'If nobody touches it: tell people after',
  clockMoveMinutes: 'If nobody touches it: move after',
  notifyAudience: 'Who is told',
  notifyTechnicianIds: 'Who is told: named people',
  notifyChannels: 'Who is told: how',
  nobodyMode: 'Nobody at work',
  nobodyContactTechnicianId: 'Nobody at work: person told',
  coordinatorTechnicianId: 'Workspace coordinator',
  coordinators: 'Coordinators',
  maxMoves: 'Most moves',
  ackEnabled: '"I\'m on it"',
  ownerViewAcks: 'Owner viewing counts',
  afterHoursAutoPage: 'Page on-call after hours',
  onCallOrder: 'On-call order',
  onCallHandoverDay: 'On-call handover day',
  onCallHandoverTime: 'On-call handover time',
  onCallAnchorDate: 'On-call start date',
};

const VALUE_LABEL = {
  raiseManualAction: { notify: 'tell people only', move: 'move it too' },
  notifyAudience: { on_shift: 'everyone at work', group: 'the ticket’s group', named: 'named people' },
  nobodyMode: { hold: 'leave it and tell a person', on_call: 'give it to the on-call person' },
};
const CHANNEL_LABEL = { teams: 'Teams', email: 'E-mail' };

export function changeFieldLabel(field) {
  return FIELD_LABEL[field] || field;
}

export function changeValueLabel(field, value, { techById = new Map() } = {}) {
  const person = (id) => techById.get(Number(id))?.name || `Person ${id}`;
  if (field === 'coordinators') {
    const ids = Array.isArray(value?.technicianIds) ? value.technicianIds : [];
    if (!ids.length) return 'nobody';
    return `${ids.map(person).join(', ')} (${value.mode === 'all' ? 'all at once' : 'first who is working'})`;
  }
  if (/TechnicianIds$|^onCallOrder$/.test(field)) {
    const ids = Array.isArray(value) ? value : [];
    return ids.length ? ids.map(person).join(', ') : 'nobody';
  }
  if (/TechnicianId$/.test(field)) return value === null || value === undefined ? 'nobody' : person(value);
  if (/Priorities$/.test(field)) return (Array.isArray(value) ? value : []).map((p) => PRIORITY_LABEL[p] || p).join(' and ') || 'nothing';
  if (field === 'notifyChannels') return (Array.isArray(value) ? value : []).map((c) => CHANNEL_LABEL[c] || c).join(' and ') || 'nothing';
  if (value === null || value === undefined || value === '') return '—';
  if (field === 'mode') return MODE_INFO[value]?.label || String(value);
  if (/Enabled$/.test(field)) return value ? 'on' : 'off';
  if (/Minutes$/.test(field)) return `${value} min`;
  if (field === 'onCallHandoverDay') return WEEKDAYS[Number(value)] || String(value);
  if (VALUE_LABEL[field]) return VALUE_LABEL[field][value] || String(value);
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** The server's lists arrive bare or as { items }. */
export const listOf = (data) => (Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : []);
