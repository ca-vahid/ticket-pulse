/**
 * Hand-back risk and the fairness boost — the rules get_assignment_risk_signals
 * applies to each candidate (30 Nov 2026).
 *
 * Why: a technician was a candidate in most of a day's automatic assignments
 * and got none. The model kept citing "medium risk from a past hand-back", but
 * most of those hand-backs said nothing about whether the person can do the
 * work ("I'm at home today" while they were in the office, "share the load",
 * "he already has a laptop ticket"). Every hand-back in the subcategory cost
 * 0.3, and a busy word in a note from ANY day in the lookback cost 0.65.
 *
 * The rules now:
 *  - Only real skill/fit hand-backs count against a person in the subcategory
 *    (competency, access, escalate, or an "other" note that reads as fit): 0.2.
 *  - Location hand-backs do not count on a day the person is in the office.
 *    On a day they work from home or are remote again, they count lightly (0.1).
 *  - Capacity / busy / unavailable reasons count only on the day they were
 *    given: 0.5 plus the day's suppression. Redistribution notes ("share the
 *    load", "someone else has it") count for nothing beyond that day's count.
 *  - No stated reason (a FreshService-side reassignment, a skipped dialog, a
 *    note that says nothing) counts lightly: 0.1.
 *  - Same-day hand-backs of any kind: 1 → 0.15, 2 or more → 0.35.
 *  - Same-ticket rejection 0.95, leave, shift and workload are unchanged.
 *  - Fairness: on shift, not off, not suppressed, and no tickets yet today once
 *    the day is under way → penalty − 0.15 (floor 0), with a flag the model reads.
 *
 * Pure: no imports and no I/O, so the read-only replay script can use the same
 * rules the pipeline does.
 */

/** Note text that reads as busy or away (the note-text guess, unchanged since 2026-05). */
export const RISK_REASON_PATTERN = /\b(busy|no time|meeting|unavailable|not available|ooo|out of office|away|vacation|time off|on leave|back tomorrow|until tomorrow|few days off|fully booked|booked solid)\b/i;

// What an "Other" note says. Checked in this order: busy, then fit when the
// note names a skill/access gap, then location, then fit, then redistribution.
const CAPACITY_NOTE_PATTERN = /\b(swamped|slammed|overloaded|over ?loaded|too many|too much on|full plate|plate is full|no bandwidth|at capacity|capacity|backlog(ged)?|snowed under)\b/i;
// A skill or access gap wins over location words in the same note ("physical
// server, not my area", "no remote access to the server").
const FIT_FIRST_PATTERN = /\b(access|admin rights|permissions?|skills?|not my (area|expertise|skill|field|wheelhouse)|don'?t know how|do not know how|lack(ing)?)\b/i;
// Bare "remote" / "physical" are left out: they describe the work as often as the place.
const LOCATION_NOTE_PATTERN = /\b(at home|from home|wfh|work(ing)? from home|remote today|working remotely|in[- ]person|on[- ]?site|in the office|not in (the )?office|out of (the )?office today|desk[- ]?side|walk[- ]?up|different (office|site|location|city)|other office|another office|travel(l?ing)?|not on site)\b/i;
const FIT_NOTE_PATTERN = /\b(not sure how|don'?t know how|do not know how|no idea how|no experience|not familiar|unfamiliar|not my (area|expertise|skill|field|wheelhouse)|out(side)? of my (depth|area|league|wheelhouse|expertise)|beyond my|not trained|never (done|worked|used|touched)|lack(ing)? (the )?(skills?|knowledge|experience)|need(s)? (a |an |someone )?(more )?(senior|advanced|experienced|specialist|expert)|more (senior|advanced|experienced)|specialist|escalat\w*|skills?|expertise|no access|don'?t have access|do not have access|no permission|permissions?)\b/i;
const REDISTRIBUTION_NOTE_PATTERN = /\b(share the (load|work)|spread (the )?(load|work)|someone else|somebody else|already (has|have|got|working|handling|on)|already assigned|give (it|this) to|pass(ed)? (it|this) (on )?to|balance|load[- ]?balanc\w*|another (tech|agent|person|teammate|colleague)|fairer)\b/i;

/** Hand-back codes that say the person was not the right fit for the work. */
const FIT_CODES = new Set(['competency', 'access', 'escalate']);

export const HAND_BACK_KINDS = Object.freeze({
  FIT: 'fit',
  LOCATION: 'location',
  CAPACITY: 'capacity',
  REDISTRIBUTION: 'redistribution',
  UNKNOWN: 'unknown',
});

/** Penalties (0–1). Hand-back weights lowered 30 Nov 2026; workload/leave/shift unchanged. */
export const HAND_BACK_RISK_WEIGHTS = Object.freeze({
  sameTicketRejected: 0.95,
  fullDayOff: 0.9,
  sameDayBusy: 0.5, // was 0.65 and matched a busy word from any day in the lookback
  sameDayTwoPlus: 0.35, // was 0.45
  sameDayOne: 0.15, // was 0.22
  fitSameSubcategory: 0.2, // was 0.3 for ANY hand-back in the subcategory
  lightSameSubcategory: 0.1, // no stated reason, or location while remote today (new)
  offShift: 0.15,
  openHeavy: 0.25, // ≥ 15 open
  openMedium: 0.15, // ≥ 10 open
});

export const OPEN_HEAVY_AT = 15;
export const OPEN_MEDIUM_AT = 10;

/**
 * The fairness boost. The window opens at 11:00 in the workspace's time zone,
 * or earlier once the candidates have been given TEAM_TICKETS_TODAY tickets
 * between them (a busy morning has already handed out a fair share).
 */
export const FAIRNESS_RULE = Object.freeze({
  penaltyReduction: 0.15,
  afterLocalHour: 11,
  teamTicketsToday: 8,
  note: 'No tickets yet today — prefer when similarly qualified',
});

/** What an "Other" note (or any free text) says, or null when it says nothing we can read. */
export function classifyReasonNote(note) {
  const text = String(note || '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (RISK_REASON_PATTERN.test(text) || CAPACITY_NOTE_PATTERN.test(text)) return HAND_BACK_KINDS.CAPACITY;
  if (FIT_FIRST_PATTERN.test(text)) return HAND_BACK_KINDS.FIT;
  if (LOCATION_NOTE_PATTERN.test(text)) return HAND_BACK_KINDS.LOCATION;
  if (FIT_NOTE_PATTERN.test(text)) return HAND_BACK_KINDS.FIT;
  if (REDISTRIBUTION_NOTE_PATTERN.test(text)) return HAND_BACK_KINDS.REDISTRIBUTION;
  return null;
}

/**
 * The kind of one hand-back.
 * @param {object} p
 * @param {string|null} p.code   stored reason code (location | capacity | competency | access | escalate | other | skipped) or null
 * @param {string|null} p.note   the stored note
 * @param {string|null} p.noteGuess  ticket-thread text near the hand-back that matched RISK_REASON_PATTERN (only used without a stated reason)
 */
export function classifyHandBack({ code = null, note = null, noteGuess = null } = {}) {
  const c = String(code || '').trim().toLowerCase();
  if (FIT_CODES.has(c)) return HAND_BACK_KINDS.FIT;
  if (c === 'location') return HAND_BACK_KINDS.LOCATION;
  if (c === 'capacity') return HAND_BACK_KINDS.CAPACITY;
  if (c === 'other') return classifyReasonNote(note) || HAND_BACK_KINDS.UNKNOWN;
  // skipped, or no stored reason (FS-side reassignment): only a busy note-guess is readable.
  if (noteGuess && RISK_REASON_PATTERN.test(String(noteGuess))) return HAND_BACK_KINDS.CAPACITY;
  return HAND_BACK_KINDS.UNKNOWN;
}

/** Local hour (0–23) of `now` in `timezone`. */
export function localHourIn(timezone, now = new Date()) {
  try {
    const hour = new Intl.DateTimeFormat('en-US', { timeZone: timezone || 'America/Vancouver', hour: '2-digit', hour12: false })
      .formatToParts(now)
      .find((part) => part.type === 'hour')?.value;
    const n = Number(hour);
    return Number.isFinite(n) ? n % 24 : 0;
  } catch {
    return now.getUTCHours();
  }
}

/** True once the fairness boost may apply today. */
export function isFairnessWindowOpen({ timezone, now = new Date(), teamAssignedToday = 0 } = {}) {
  return localHourIn(timezone, now) >= FAIRNESS_RULE.afterLocalHour
    || Number(teamAssignedToday || 0) >= FAIRNESS_RULE.teamTicketsToday;
}

/**
 * How one hand-back is weighed, for the model: { counted, weight, why }.
 * Fit (0.2), location-while-remote (0.1) and no-stated-reason (0.1) count only
 * when the handed-back ticket is in the SAME subcategory as this one — the
 * same scope the old 0.3 rule used. Busy reasons count only on the day given;
 * redistribution never counts beyond that day's hand-back count.
 */
export function describeHandBackWeight({ kind, sameDay, sameSubcategory, remoteToday }) {
  const W = HAND_BACK_RISK_WEIGHTS;
  if (kind === HAND_BACK_KINDS.CAPACITY) {
    return sameDay
      ? { counted: true, weight: W.sameDayBusy, why: 'Busy/unavailable today — suppressed for the rest of today only' }
      : { counted: false, weight: 0, why: 'Busy/unavailable on an earlier day — says nothing about fit' };
  }
  if (kind === HAND_BACK_KINDS.REDISTRIBUTION) {
    return { counted: false, weight: 0, why: 'Passed on to share the load — not evidence of poor fit' };
  }
  if (kind === HAND_BACK_KINDS.LOCATION) {
    if (!remoteToday) return { counted: false, weight: 0, why: 'Location reason, and they are in the office today — not counted' };
    return sameSubcategory
      ? { counted: true, weight: W.lightSameSubcategory, why: 'Location reason, and they are remote again today — light' }
      : { counted: false, weight: 0, why: 'Location reason in another subcategory — not counted' };
  }
  if (kind === HAND_BACK_KINDS.FIT) {
    return sameSubcategory
      ? { counted: true, weight: W.fitSameSubcategory, why: 'Skill/fit hand-back in this subcategory' }
      : { counted: false, weight: 0, why: 'Skill/fit hand-back in another subcategory — not counted here' };
  }
  return sameSubcategory
    ? { counted: true, weight: W.lightSameSubcategory, why: 'No stated reason, same subcategory — light' }
    : { counted: false, weight: 0, why: 'No stated reason, another subcategory — not counted' };
}

/**
 * One candidate's penalty under the current rules.
 *
 * @param {object} p
 * @param {boolean} p.sameTicketRejected
 * @param {boolean} p.fullDayOff
 * @param {boolean} [p.offToday]       any OFF leave today, half days included (blocks the fairness boost)
 * @param {boolean} p.remoteToday      WFH (full or half day) or a remote base today
 * @param {boolean} p.onShift
 * @param {number}  p.openTickets
 * @param {number}  p.todayAssigned
 * @param {Array<{kind:string, sameDay:boolean, sameSubcategory:boolean}>} p.handBacks  rejected episodes in the lookback
 * @param {boolean} p.fairnessWindowOpen
 * @param {boolean} [p.restricted]     a restrictive routing note (isRestrictiveRoutingNote): never boosted
 */
export function assessCandidateRisk({
  sameTicketRejected = false,
  fullDayOff = false,
  offToday = false,
  remoteToday = false,
  onShift = true,
  openTickets = 0,
  todayAssigned = 0,
  handBacks = [],
  fairnessWindowOpen = false,
  restricted = false,
} = {}) {
  const W = HAND_BACK_RISK_WEIGHTS;
  const signals = { fit: 0, location: 0, locationCounted: 0, capacity: 0, capacityToday: 0, redistribution: 0, unknown: 0 };
  let sameDayCount = 0;
  let busyToday = false;
  let handBackPenalty = 0;
  let countedSubcategoryHandBacks = 0;

  for (const hb of handBacks) {
    const kind = hb.kind || HAND_BACK_KINDS.UNKNOWN;
    if (hb.sameDay) sameDayCount += 1;
    if (signals[kind] !== undefined) signals[kind] += 1;
    if (kind === HAND_BACK_KINDS.CAPACITY && hb.sameDay) {
      busyToday = true;
      signals.capacityToday += 1;
    }
    const weighed = describeHandBackWeight({ kind, sameDay: !!hb.sameDay, sameSubcategory: !!hb.sameSubcategory, remoteToday });
    if (kind === HAND_BACK_KINDS.LOCATION && weighed.counted) signals.locationCounted += 1;
    if (weighed.counted && kind !== HAND_BACK_KINDS.CAPACITY) {
      countedSubcategoryHandBacks += 1;
      handBackPenalty = Math.max(handBackPenalty, weighed.weight);
    }
  }

  let riskPenalty = 0;
  if (sameTicketRejected) riskPenalty = Math.max(riskPenalty, W.sameTicketRejected);
  if (fullDayOff) riskPenalty = Math.max(riskPenalty, W.fullDayOff);
  if (busyToday) riskPenalty = Math.max(riskPenalty, W.sameDayBusy);
  if (sameDayCount >= 2) riskPenalty = Math.max(riskPenalty, W.sameDayTwoPlus);
  else if (sameDayCount === 1) riskPenalty = Math.max(riskPenalty, W.sameDayOne);
  riskPenalty = Math.max(riskPenalty, handBackPenalty);
  if (!onShift) riskPenalty = Math.max(riskPenalty, W.offShift);
  if (openTickets >= OPEN_HEAVY_AT) riskPenalty = Math.max(riskPenalty, W.openHeavy);
  else if (openTickets >= OPEN_MEDIUM_AT) riskPenalty = Math.max(riskPenalty, W.openMedium);

  const suppressed = sameTicketRejected || fullDayOff || busyToday;
  const penaltyBeforeFairness = riskPenalty;
  let fairness = null;
  // Never overrides a same-ticket rejection, an active suppression, leave or a
  // restrictive routing note; never for a heavy queue (≥ OPEN_HEAVY_AT open);
  // never for someone who handed a ticket back today (the advice would say both).
  if (
    fairnessWindowOpen && onShift && !suppressed && !offToday && !restricted
    && Number(todayAssigned || 0) === 0
    && Number(openTickets || 0) < OPEN_HEAVY_AT
    && sameDayCount === 0
  ) {
    riskPenalty = Math.max(0, riskPenalty - FAIRNESS_RULE.penaltyReduction);
    fairness = {
      noTicketsToday: true,
      note: FAIRNESS_RULE.note,
      penaltyReduction: Number(Math.min(FAIRNESS_RULE.penaltyReduction, penaltyBeforeFairness).toFixed(2)),
    };
  }

  return {
    riskPenalty: Number(riskPenalty.toFixed(2)),
    penaltyBeforeFairness: Number(penaltyBeforeFairness.toFixed(2)),
    busyToday,
    suppressed,
    sameDayCount,
    countedSubcategoryHandBacks,
    handBackSignals: signals,
    fairness,
  };
}
