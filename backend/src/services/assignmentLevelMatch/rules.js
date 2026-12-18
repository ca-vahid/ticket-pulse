/**
 * Level match — the rules (Vahid, 26 Oct 2026).
 *
 * The AI ranked the most skilled person first on every ticket, so the expert
 * in a subcategory got all of it — even "add a Claude seat", which anyone
 * trained can do (Monday: Alexey 12, Soheil 1). Higher levels exist for
 * HARDER requests, not for every request in the subcategory.
 *
 * So the AI now judges the level THIS request needs (basic … expert) and the
 * code picks the person:
 *   1. Everyone the AI recommended who holds the ticket's skill at that level
 *      or above qualifies. Exact-subcategory skill beats parent-category skill.
 *   2. Among those, extra skill gives no edge: fewest tickets received today
 *      wins, then fewest open tickets, then the AI's own order — but never
 *      someone with 5+ more open tickets than a qualified AI pick unless
 *      their day is lighter by 2+ (QA 11-23 item 1).
 *   3. People on leave, off shift (while someone qualified is on shift), who
 *      already rejected this ticket, or who carry a RESTRICTIVE routing note
 *      (30 Nov 2026: an additive note such as "always assign phone child
 *      tickets to …" no longer blocks) are never promoted. The AI's own pick
 *      is always allowed to stay.
 * The pool is the AI's recommendation list on purpose: those are people it
 * already judged fit for location, presence and history.
 *
 * Pure: no database, no clock of its own (callers pass `now`).
 */

export const LEVELS = Object.freeze(['basic', 'intermediate', 'advanced', 'expert']);
export const MODES = Object.freeze(['off', 'shadow', 'live']);
/** The workspace that starts in Shadow (IT). Every other workspace starts off. */
export const DEFAULT_SHADOW_WORKSPACES = Object.freeze([1]);
export const HISTORY_LIMIT = 30;
/**
 * Fitness floor: only people the AI scored within this much of its first
 * choice can be promoted. The AI's score carries what the rule cannot see —
 * role, seniority, location, history — so a manager listed as a distant
 * back-up is never handed a seat request just for having a light day.
 */
export const SCORE_MARGIN = 0.15;
/** The score window an admin may set (QA 12-17): 0.05 – 0.5, default SCORE_MARGIN. */
export const SCORE_WINDOW_MIN = 0.05;
export const SCORE_WINDOW_MAX = 0.5;

export const OUTCOMES = Object.freeze({
  KEPT: 'kept',          // the AI's pick is already the right person
  MOVED: 'moved',        // someone qualified with less load gets it
  NO_LEVEL: 'no_level',  // the AI did not judge a level — nothing to do
  NO_SKILL: 'no_skill',  // the ticket has no category, or nobody listed holds it
});

export function levelNum(level) {
  const i = LEVELS.indexOf(String(level || '').trim().toLowerCase());
  return i === -1 ? 0 : i + 1;
}

export function normalizeLevel(value) {
  const v = String(value ?? '').trim().toLowerCase();
  return LEVELS.includes(v) ? v : null;
}

export function defaultSettings(workspaceId = null) {
  return {
    mode: DEFAULT_SHADOW_WORKSPACES.includes(Number(workspaceId)) ? 'shadow' : 'off',
    preferLowestLevel: false,
    scoreWindow: SCORE_MARGIN,
  };
}

/** A score window as stored: two decimals, inside the allowed range, else null. */
export function normalizeScoreWindow(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n * 100) / 100;
  return rounded >= SCORE_WINDOW_MIN - 1e-9 && rounded <= SCORE_WINDOW_MAX + 1e-9 ? rounded : null;
}

/** Whatever was stored (JSON string, object, nothing) → a complete settings object. */
export function normalizeSettings(raw, workspaceId = null) {
  const base = defaultSettings(workspaceId);
  let stored = raw;
  if (typeof raw === 'string') {
    try { stored = JSON.parse(raw); } catch { stored = null; }
  }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) stored = {};
  return {
    mode: MODES.includes(stored.mode) ? stored.mode : base.mode,
    // QA 12-17: the lowest qualified level wins; how close to the AI's top score a person must be.
    preferLowestLevel: stored.preferLowestLevel === true,
    scoreWindow: normalizeScoreWindow(stored.scoreWindow) ?? base.scoreWindow,
    persisted: Object.keys(stored).length > 0,
    updatedAt: typeof stored.updatedAt === 'string' ? stored.updatedAt : null,
    updatedBy: typeof stored.updatedBy === 'string' ? stored.updatedBy : null,
    history: Array.isArray(stored.history) ? stored.history.slice(0, HISTORY_LIMIT) : [],
  };
}

/**
 * A partial change: any of { mode, preferLowestLevel, scoreWindow }.
 * @returns {{ next, changes, errors }}
 */
export function applyPatch(current, patch = {}, { by = null, now = new Date() } = {}) {
  const asked = ['mode', 'preferLowestLevel', 'scoreWindow'].filter((k) => patch?.[k] !== undefined);
  if (!asked.length) return { next: current, changes: [], errors: ['Nothing to change.'] };
  const errors = [];
  const wanted = {};
  if (patch.mode !== undefined) {
    if (MODES.includes(patch.mode)) wanted.mode = patch.mode;
    else errors.push(`mode must be one of ${MODES.join(', ')}`);
  }
  if (patch.preferLowestLevel !== undefined) {
    if (typeof patch.preferLowestLevel === 'boolean') wanted.preferLowestLevel = patch.preferLowestLevel;
    else errors.push('preferLowestLevel must be true or false');
  }
  if (patch.scoreWindow !== undefined) {
    const w = normalizeScoreWindow(patch.scoreWindow);
    if (w === null) errors.push(`The score window must be a number from ${SCORE_WINDOW_MIN} to ${SCORE_WINDOW_MAX}`);
    else wanted.scoreWindow = w;
  }
  if (errors.length) return { next: current, changes: [], errors };
  const changes = Object.entries(wanted)
    .filter(([field, to]) => current[field] !== to)
    .map(([field, to]) => ({ field, from: current[field], to }));
  if (!changes.length) return { next: current, changes: [], errors: [] };
  const at = now.toISOString();
  return {
    next: {
      ...current,
      ...wanted,
      persisted: true,
      updatedAt: at,
      updatedBy: by || null,
      history: [{ at, by: by || null, changes }, ...(current.history || [])].slice(0, HISTORY_LIMIT),
    },
    changes,
    errors: [],
  };
}

export function toStored(settings) {
  return {
    mode: settings.mode,
    preferLowestLevel: settings.preferLowestLevel === true,
    scoreWindow: normalizeScoreWindow(settings.scoreWindow) ?? SCORE_MARGIN,
    updatedAt: settings.updatedAt,
    updatedBy: settings.updatedBy,
    history: settings.history || [],
  };
}

/** HH:MM in a time zone at `now`, as minutes since midnight. */
function localMinutes(now, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
    const h = Number(parts.find((p) => p.type === 'hour')?.value);
    const m = Number(parts.find((p) => p.type === 'minute')?.value);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
  } catch {
    return null;
  }
}

const toMinutes = (hhmm, fallback) => {
  const [h, m] = String(hhmm || fallback).split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
};

/** Is the person inside their working hours at `now`? Unknown → true (never exclude on a guess). */
export function onShiftAt(person, now, fallbackTimeZone = 'America/Vancouver') {
  const minutes = localMinutes(now, person.timezone || fallbackTimeZone);
  if (minutes === null) return true;
  const start = toMinutes(person.workStartTime, '09:00');
  const end = toMinutes(person.workEndTime, '17:00');
  return end <= start ? (minutes >= start || minutes < end) : (minutes >= start && minutes < end);
}

/**
 * The person's best skill for this ticket: exact subcategory (priority 2) over
 * the parent category (priority 1). Same rule as find_matching_agents.
 * `broad` marks a parent-category skill on a ticket that has a subcategory: a
 * broad "Security: expert" says nothing about firewall firmware, so it never
 * earns a move (27 Oct 2026, #65201 bounced back as a competency mismatch).
 * @param {Array<{categoryId:number, level:string}>} skills
 */
export function skillFor(skills, { categoryId = null, subcategoryId = null } = {}) {
  const exact = subcategoryId ? skills.find((s) => s.categoryId === subcategoryId) : null;
  if (exact) return { level: normalizeLevel(exact.level), num: levelNum(exact.level), priority: 2 };
  const parent = categoryId ? skills.find((s) => s.categoryId === categoryId) : null;
  if (parent) {
    const skill = { level: normalizeLevel(parent.level), num: levelNum(parent.level), priority: 1 };
    return subcategoryId ? { ...skill, broad: true } : skill;
  }
  return null;
}

/**
 * Does this routing note restrict who gets work (30 Nov 2026)?
 *
 * Level match and Time-zone fit never promote someone whose note limits them
 * ("Manager — only recommend when nobody else qualified is available", "Do not
 * assign printer tickets"). They used to skip ANY note, so people with an
 * additive note ("For child tickets related to phones, always assign to …")
 * could never be given a ticket by the rule, even on a day with nothing.
 *
 * A note is ADDITIVE only when it reads as adding work (always assign / prefer
 * / route … to) AND carries no negation or limitation anywhere ("Doesn’t do
 * hardware; send hardware to the desk team" names a destination but restricts
 * the person). Everything else, unclear wording included, is restrictive: the
 * safe default — a miss keeps someone out of a move, never forces work on them.
 */
const RESTRICTIVE_NOTE = /\b(only|last resort|do not|never|avoid|unless|manager|escalations?|exclude[ds]?|excluding|reduced capacity|part[- ]time|limited|back[- ]?up|except|nobody else|no one else|if needed|when needed|on hold)\b/i;
// Negation or limitation anywhere in the note: never additive.
const LIMITING_NOTE = /\b(not|no|\w+n't|cannot|no longer|instead|overflow|director|lead|supervisor|head of|contractor|student|co-?op|intern|leaving|days? a week|(mon|tues|wednes|thurs|fri|satur|sun)days?|mornings?|afternoons?)\b/i;
const ADDITIVE_NOTE = /\b(always (assign|route|send|give)|prefer(red|ably)?|(assign|route|send|give)s? (\w+ ){0,6}to|go(es)? to|first choice|point of contact|specialist (for|in)|handles?|owns?|can take|good (for|with)|happy to take)\b/i;

export function isRestrictiveRoutingNote(note) {
  const text = String(note ?? '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (!text) return false;
  const additive = ADDITIVE_NOTE.test(text) && !LIMITING_NOTE.test(text) && !RESTRICTIVE_NOTE.test(text);
  return !additive;
}

/** The rule before 30 Nov 2026: any routing note blocked promotion (kept for the replay). */
export const anyRoutingNoteBlocks = (note) => Boolean(String(note ?? '').trim());

/**
 * The decision.
 * @param {object} input
 * @param {string|null} input.requiredLevel  what the AI judged this request needs
 * @param {number} input.aiPickId            who the AI (and earlier rules) chose
 * @param {Array} input.candidates           the AI's list, in its order:
 *   { techId, techName, rank, score, skill: {level,num,priority}|null, today, open,
 *     onLeave, onShift, rejectedThisTicket, routingNote, assignableOnly }
 * @param {number} [input.scoreMargin]       see SCORE_MARGIN
 * @param {number} [input.openGap]           see OPEN_LOAD_GAP
 * @param {number} [input.todayOverride]     see TODAY_GAP_OVERRIDE
 * @param {(note:string|null) => boolean} [input.noteBlocks]  which routing notes block a promotion
 *   (default isRestrictiveRoutingNote; the replay passes anyRoutingNoteBlocks for the old rule)
 * @param {boolean} [input.preferLowestLevel]  QA 12-17: among the qualified, the LOWEST level wins
 *   (lightest day breaks ties within it); a higher level only when nobody lower qualifies or every lower
 *   person is held back by a load guard (the open-load gap, or LOWER_LEVEL_TODAY_GAP more tickets today)
 * @param {number} [input.lowerLevelTodayGap]  see LOWER_LEVEL_TODAY_GAP
 * @returns {{ outcome, techId, techName, from, requiredLevel, considered, sentence,
 *   moveReason?, skipped?, skipReason?, excluded? }}
 *   `excluded`: the people the AI listed who were not considered, each with the reason (QA 12-17).
 */
export function decide({
  requiredLevel, aiPickId, candidates = [], scoreMargin = SCORE_MARGIN, openGap = OPEN_LOAD_GAP, todayOverride = TODAY_GAP_OVERRIDE,
  noteBlocks = isRestrictiveRoutingNote, preferLowestLevel = false, lowerLevelTodayGap = LOWER_LEVEL_TODAY_GAP,
}) {
  const need = normalizeLevel(requiredLevel);
  const pick = candidates.find((c) => c.techId === aiPickId) || null;
  const base = {
    techId: aiPickId, techName: pick?.techName || null, from: { techId: aiPickId, techName: pick?.techName || null },
    requiredLevel: need, considered: [],
  };
  if (!need) return { ...base, outcome: OUTCOMES.NO_LEVEL, sentence: null };

  const needNum = levelNum(need);
  const margin = Number.isFinite(Number(scoreMargin)) ? Number(scoreMargin) : SCORE_MARGIN;
  const scores = candidates.map((c) => Number(c.score)).filter(Number.isFinite);
  const topScore = scores.length ? Math.max(...scores) : null;
  const closeEnough = (c) => topScore === null || !Number.isFinite(Number(c.score)) || Number(c.score) >= topScore - margin - 1e-9;
  // Why someone the AI listed is not considered (QA 12-17: the run record says so).
  const excludedFor = new Map();
  const out = (c, reason) => { if (!excludedFor.has(c.techId)) excludedFor.set(c.techId, reason); return false; };
  const promotable = (c) => {
    if (c.techId === aiPickId) return true;
    if (c.onLeave) return out(c, 'on_leave');
    if (c.rejectedThisTicket) return out(c, 'rejected_this_ticket');
    if (c.assignableOnly) return out(c, 'assignable_only');
    if (noteBlocks(c.routingNote)) return out(c, 'routing_note');
    if (c.skill?.broad) return out(c, 'category_skill_only');
    if (!closeEnough(c)) return out(c, 'outside_score_window');
    return true;
  };
  const qualifies = (c) => {
    if (!c.skill) return out(c, 'no_skill');
    if (c.skill.num < needNum) return out(c, 'below_level');
    return true;
  };
  let pool = candidates.filter((c) => qualifies(c) && promotable(c));
  const excludedList = () => candidates
    .filter((c) => excludedFor.has(c.techId))
    .map((c) => ({ techId: c.techId, techName: c.techName, level: c.skill?.level || null, score: Number.isFinite(Number(c.score)) ? Number(c.score) : null, reason: excludedFor.get(c.techId) }));
  if (!pool.length) return { ...base, outcome: OUTCOMES.NO_SKILL, sentence: null, excluded: excludedList() };

  // Exact-subcategory skill first; parent-category skill only when nobody exact qualifies.
  // An AI pick who meets the level stays in the running whatever the tier: the
  // rule moves a qualified pick only to someone with a lighter day (27 Oct,
  // #65257 left Seifeddine at 1 today for Anton at 3 and came straight back).
  const bestPriority = Math.max(...pool.map((c) => c.skill.priority));
  pool = pool.filter((c) => c.skill.priority === bestPriority || c.techId === aiPickId || out(c, 'category_skill_only'));
  // Off-shift people only when nobody qualified is at work (the AI's pick may always stay).
  if (pool.some((c) => c.onShift)) pool = pool.filter((c) => c.onShift || c.techId === aiPickId || out(c, 'off_shift'));

  const byLoad = (a, b) => (a.today - b.today) || (a.open - b.open) || (a.rank - b.rank);
  // QA 12-17 (Vahid): the lowest qualified level first, lightest day within it.
  const ordered = [...pool].sort(preferLowestLevel ? (a, b) => (a.skill.num - b.skill.num) || byLoad(a, b) : byLoad);
  const pickInPool = pool.find((c) => c.techId === aiPickId);

  // Open load counts too (QA 11-23 item 1, TP-1042): one ticket fewer today
  // never outweighs a much heavier queue. Someone carrying OPEN_LOAD_GAP or
  // more open tickets than a qualified AI pick is passed over unless their
  // day is lighter by TODAY_GAP_OVERRIDE or more. Only against a pick who
  // meets the level — a pick who does not is moved for skill, not for load.
  const skipped = [];
  let chosen = null;
  for (const c of ordered) {
    const skip = pickInPool && c.techId !== aiPickId
      ? (loadSkip(c, pickInPool, { openGap, todayOverride }) || (preferLowestLevel ? busierDaySkip(c, pickInPool, { todayGap: lowerLevelTodayGap }) : null))
      : null;
    if (!skip) { chosen = c; break; }
    skipped.push(skip);
  }
  chosen = chosen || pickInPool || ordered[0];
  // A tie with the AI's own pick keeps the AI's pick (at the same level, when the lowest level wins).
  if (pickInPool && pickInPool.today === chosen.today && pickInPool.open === chosen.open
    && (!preferLowestLevel || pickInPool.skill.num === chosen.skill.num)) chosen = pickInPool;

  const considered = ordered.map((c) => ({ techId: c.techId, techName: c.techName, level: c.skill.level, today: c.today, open: c.open }));
  const skipFields = skipped.length ? { skipped, skipReason: skipped[0].reason } : { skipped: [], skipReason: null };
  const excluded = excludedList();
  if (chosen.techId === aiPickId) {
    const who = chosen.techName || 'the AI’s pick';
    const lowest = preferLowestLevel && ordered.every((c) => c.skill.num >= chosen.skill.num);
    let sentence;
    if (skipped.length) sentence = `Needs ${need}; kept with ${who}: ${skipped[0].sentenceTail}.`;
    else if (preferLowestLevel && lowest) sentence = `Needs ${need}; ${who} has the lowest qualified level here (${chosen.skill.level}) and the lightest day at that level (${chosen.today} today, ${chosen.open} open).`;
    else sentence = `Needs ${need}; ${who} qualifies and has the lightest load today (${chosen.today} today, ${chosen.open} open).`;
    return {
      ...base, outcome: OUTCOMES.KEPT, considered, moveReason: null, ...skipFields, excluded, sentence,
    };
  }
  const { moveReason, sentence } = moveSentence({
    need, chosen, pick: pickInPool ? pick : null, pickAny: pick, preferLowestLevel,
  });
  return {
    ...base,
    outcome: OUTCOMES.MOVED,
    techId: chosen.techId,
    techName: chosen.techName,
    considered,
    moveReason,
    ...skipFields,
    excluded,
    sentence,
  };
}

/** Open-load gap that blocks a move (QA 11-23 item 1). */
export const OPEN_LOAD_GAP = 5;
/** …unless the other person's day is lighter by at least this many tickets. */
export const TODAY_GAP_OVERRIDE = 2;

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * QA 12-17 review: with "lowest qualified level" on, a lower-level person who
 * already has this many MORE tickets today than the AI's pick is passed over —
 * the lowest level must not become the busiest person's whole day.
 */
export const LOWER_LEVEL_TODAY_GAP = 3;

/** Why a lower-level `c` may not take the ticket from the qualified pick on a busier day, or null. */
function busierDaySkip(c, pick, { todayGap = LOWER_LEVEL_TODAY_GAP } = {}) {
  if (!(c.skill?.num < (pick.skill?.num || 0))) return null;
  const todayMore = c.today - pick.today;
  if (todayMore < todayGap) return null;
  const sentenceTail = `${c.techName || 'the other person'} is at a lower level but already has ${plural(todayMore, 'more ticket', 'more tickets')} today`;
  return {
    techId: c.techId, techName: c.techName, open: c.open, today: c.today, todayMore,
    reason: `kept: ${sentenceTail}`,
    sentenceTail,
  };
}

/** Why `c` may not take the ticket from the qualified pick, or null. */
function loadSkip(c, pick, { openGap = OPEN_LOAD_GAP, todayOverride = TODAY_GAP_OVERRIDE } = {}) {
  const openMore = c.open - pick.open;
  const todayFewer = pick.today - c.today;
  if (openMore < openGap || todayFewer >= todayOverride) return null;
  const fewer = todayFewer > 0 ? `only ${todayFewer} fewer today` : 'no fewer today';
  const sentenceTail = `${c.techName || 'the other person'} has ${plural(openMore, 'more open ticket', 'more open tickets')} and ${fewer}`;
  return {
    techId: c.techId, techName: c.techName, open: c.open, today: c.today, openMore, todayFewer,
    reason: `kept: ${sentenceTail}`,
    sentenceTail,
  };
}

/** "Both advanced in Teams" / "Priya Nair is expert, Eli Park advanced in Teams". */
function levelsPhrase(chosen, pick) {
  const a = chosen.skill || {};
  const b = pick.skill || {};
  const sameName = Boolean(a.name && a.name === b.name);
  const where = (s) => (s.name ? ` in ${s.name}` : '');
  if (a.level === b.level && (sameName || (!a.name && !b.name))) return `Both ${a.level}${sameName ? ` in ${a.name}` : ''}`;
  if (sameName) return `${chosen.techName} is ${a.level}, ${pick.techName} ${b.level} in ${a.name}`;
  return `${chosen.techName} is ${a.level}${where(a)}, ${pick.techName} ${b.level || 'unrated'}${where(b)}`;
}

/**
 * The move sentence gives the REAL reason (QA 11-23 item 2). "Extra skill is
 * not needed" only when the new person's level really is lower than the pick's.
 * @returns {{ moveReason: 'pick_below_level'|'lowest_level'|'less_skill_needed'|'lighter_day'|'fewer_open', sentence }}
 */
function moveSentence({
  need, chosen, pick, pickAny, preferLowestLevel = false,
}) {
  const to = chosen.techName;
  if (!pick) {
    const was = pickAny
      ? `${pickAny.techName} (${pickAny.skill?.level || 'no skill'}, ${pickAny.today} today, ${pickAny.open} open)`
      : 'the AI’s pick';
    return {
      moveReason: 'pick_below_level',
      sentence: `Needs ${need}: ${to} (${chosen.skill.level}, ${chosen.today} today, ${chosen.open} open) instead of ${was}, who does not hold this skill at that level.`,
    };
  }
  if (preferLowestLevel && chosen.skill.num < (pick.skill?.num || 0)) {
    // QA 12-17: the lowest qualified level gets it — the reason is the level, not the load.
    return {
      moveReason: 'lowest_level',
      sentence: `Needs ${need}: ${to} (${chosen.skill.level}, ${chosen.today} today, ${chosen.open} open) instead of ${pick.techName} (${pick.skill.level}, ${pick.today} today, ${pick.open} open) — the lowest qualified level gets it; ${pick.skill.level} is kept for harder requests.`,
    };
  }
  if (chosen.skill.num < (pick.skill?.num || 0)) {
    return {
      moveReason: 'less_skill_needed',
      sentence: `Needs ${need}: ${to} (${chosen.skill.level}, ${chosen.today} today, ${chosen.open} open) instead of ${pick.techName} (${pick.skill.level}, ${pick.today} today, ${pick.open} open) — extra skill is not needed for this request.`,
    };
  }
  const levels = levelsPhrase(chosen, pick);
  if (chosen.today < pick.today) {
    return {
      moveReason: 'lighter_day',
      sentence: `Lighter day: ${to} (${chosen.today} today) instead of ${pick.techName} (${pick.today} today). ${levels}; ${to} has ${chosen.open} open, ${pick.techName} ${pick.open}.`,
    };
  }
  return {
    moveReason: 'fewer_open',
    sentence: `Fewer open tickets: ${to} (${chosen.open} open) instead of ${pick.techName} (${pick.open} open). ${levels}; both have ${chosen.today} today.`,
  };
}
