import { formatInTimeZone } from 'date-fns-tz';
import { levelNum, normalizeLevel } from '../assignmentLevelMatch/rules.js';
import { categoryMatches, overlapErrors, ruleLabel } from '../assignmentShares/rules.js';
import { addDaysStr, safeZone } from '../urgentResponse/rules.js';

/**
 * Cross-training — the rules (QA 12-15 item 2).
 *
 * An admin names the people who are LEARNING some categories. Routine
 * tickets in those categories (the AI judged them basic, or intermediate
 * where the rule allows) regularly go to a learner, so they learn by doing;
 * tickets that need advanced or expert skill never do. After the first
 * closed ticket the skills learner (competencyFeedbackService) gives the
 * learner a `basic` row and keeps raising it from closed tickets, exactly as
 * for anyone else. Cross-training never writes a skill row.
 *
 * Who is a learner: the people on the rule. A learner needs NO skill row —
 * that is how the first ticket in a new category reaches someone the AI would
 * never pick.
 *
 * How often: "1 in every N" routine tickets of the rule this week go to a
 * learner (the first one of the week does), or — "experts step back" — every
 * routine ticket while a learner can take it. Each learner takes at most
 * `perWeek` training tickets a week.
 *
 * Which learner: fair turns first (fewest training tickets this week), then
 * the least experienced (no skill < basic < intermediate, then fewest closed
 * tickets in the ticket's category), then the lightest day, then whoever had
 * a training ticket longest ago.
 *
 * Never: an Urgent or High ticket; a ticket with no judged level; a ticket
 * above the rule's routine level; a learner on leave, outside their working
 * hours, inactive, who handed this ticket back, at their weekly limit, or
 * finished (the end condition: a level reached, a number of tickets closed
 * while learning, or a date passed).
 *
 * Pure: no database, no clock of its own (callers pass `now`).
 */

export const SETTINGS_VERSION = 1;
export const RECORD_VERSION = 1;
export const MODES = Object.freeze(['off', 'shadow', 'live']);
/** The highest level a request may need and still go to a learner. */
export const ROUTINE_LEVELS = Object.freeze(['basic', 'intermediate']);
export const END_KINDS = Object.freeze(['level', 'closed', 'date']);
/** A learner can be "done" at these levels. Expert is never a target (and never automatic). */
export const END_LEVELS = Object.freeze(['basic', 'intermediate', 'advanced']);
export const RULE_FIELDS = Object.freeze(['name', 'mode', 'categoryIds', 'learners', 'maxLevel', 'oneInEvery', 'expertsStepBack', 'perWeek', 'end']);
export const MAX_RULES = 20;
export const MAX_LEARNERS = 25;
export const MAX_CATEGORIES = 60;
export const MAX_NAME = 80;
export const HISTORY_LIMIT = 50;
export const LIMITS = Object.freeze({ oneInEvery: [1, 20], perWeek: [1, 25], count: [1, 500] });
export const DEFAULTS = Object.freeze({
  maxLevel: 'basic',
  oneInEvery: 3,
  expertsStepBack: false,
  perWeek: 3,
  end: Object.freeze({ kind: 'level', level: 'intermediate', count: 10, date: null }),
});
/** Assessed priority ids (1 Low, 2 Medium, 3 High, 4 Urgent) at or above which a ticket is never a training ticket. */
export const PRIORITY_FLOOR = 3;
const PRIORITY_WORDS = { 3: 'High', 4: 'Urgent' };

export const OUTCOMES = Object.freeze({
  TRAINED: 'trained',          // a learner gets it (Shadow: would get it)
  KEPT: 'kept_learner',        // the pick already is a learner: nothing changes, no training turn used
  NOT_TURN: 'not_turn',        // routine, but the 1-in-N budget is used this week
  NO_LEARNER: 'no_learner',    // routine, but no learner can take it now
  NOT_ROUTINE: 'not_routine',  // the request needs more than the rule allows a learner
  NO_LEVEL: 'no_level',        // the AI judged no level: never a guess
  PRIORITY: 'priority',        // Urgent or High: handled exactly as without the rule
  YIELDED: 'yielded',          // an urgent, escalation or follow-up rule chose first
});
/**
 * Routine tickets the 1-in-N budget counts. A ticket whose usual pick already
 * is a learner (KEPT) is not counted: the rule did nothing for it, so it
 * neither earns nor spends a training turn (review of QA 12-15 #2).
 */
export const ELIGIBLE_OUTCOMES = Object.freeze([OUTCOMES.TRAINED, OUTCOMES.NOT_TURN, OUTCOMES.NO_LEARNER]);
/** A learner's training turn (the weekly limit and the budget count these). */
export const TRAINING_OUTCOMES = Object.freeze([OUTCOMES.TRAINED]);
/** Outcomes whose record names a learner. */
export const PICK_OUTCOMES = Object.freeze([OUTCOMES.TRAINED, OUTCOMES.KEPT]);
/** Every routine outcome, for the report. */
export const ROUTINE_OUTCOMES = Object.freeze([OUTCOMES.TRAINED, OUTCOMES.KEPT, OUTCOMES.NOT_TURN, OUTCOMES.NO_LEARNER]);

const RULE_ID = /^r\d{1,6}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const positiveInt = (n) => Number.isInteger(n) && n > 0;
const asList = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' ? v : null);
const ruleNumber = (id) => (typeof id === 'string' && RULE_ID.test(id) ? Number(id.slice(1)) : 0);
const cleanName = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : '');
const intIn = (v, [lo, hi], fallback) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : fallback;
};
const isDate = (v) => typeof v === 'string' && DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

export function defaultRule() {
  return {
    id: null, name: '', mode: 'off', categoryIds: [], learners: [],
    maxLevel: DEFAULTS.maxLevel, oneInEvery: DEFAULTS.oneInEvery, expertsStepBack: DEFAULTS.expertsStepBack, perWeek: DEFAULTS.perWeek,
    end: { ...DEFAULTS.end }, enabledSince: null, updatedAt: null, updatedBy: null,
  };
}

export function defaultSettings() {
  return { v: SETTINGS_VERSION, seq: 0, rules: [], updatedAt: null, updatedBy: null, history: [] };
}

/** Learners: `[{ techId, since }]` (a bare id is read as one with no `since`), each once. */
export function cleanLearners(list) {
  const seen = new Set();
  const out = [];
  for (const raw of asList(list)) {
    const techId = Number(raw && typeof raw === 'object' ? raw.techId : raw);
    if (!positiveInt(techId) || seen.has(techId)) continue;
    seen.add(techId);
    const since = raw && typeof raw === 'object' && typeof raw.since === 'string' && !Number.isNaN(Date.parse(raw.since)) ? raw.since : null;
    out.push({ techId, since });
  }
  return out.slice(0, MAX_LEARNERS);
}

export function cleanEnd(raw) {
  const e = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    kind: END_KINDS.includes(e.kind) ? e.kind : DEFAULTS.end.kind,
    level: END_LEVELS.includes(e.level) ? e.level : DEFAULTS.end.level,
    count: intIn(e.count, LIMITS.count, DEFAULTS.end.count),
    date: isDate(e.date) ? e.date : null,
  };
}

/** One stored rule (or a draft) → a complete rule. */
export function normalizeRule(raw, fallbackId = null) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    id: typeof r.id === 'string' && RULE_ID.test(r.id) ? r.id : fallbackId,
    name: cleanName(r.name),
    mode: MODES.includes(r.mode) ? r.mode : 'off',
    categoryIds: [...new Set(asList(r.categoryIds).map(Number).filter(positiveInt))].slice(0, MAX_CATEGORIES),
    learners: cleanLearners(r.learners),
    maxLevel: ROUTINE_LEVELS.includes(r.maxLevel) ? r.maxLevel : DEFAULTS.maxLevel,
    oneInEvery: intIn(r.oneInEvery, LIMITS.oneInEvery, DEFAULTS.oneInEvery),
    expertsStepBack: r.expertsStepBack === true,
    perWeek: intIn(r.perWeek, LIMITS.perWeek, DEFAULTS.perWeek),
    end: cleanEnd(r.end),
    enabledSince: str(r.enabledSince),
    updatedAt: str(r.updatedAt),
    updatedBy: str(r.updatedBy),
  };
}

/** Whatever was stored (JSON string, object, nothing, rubbish) → complete settings. Nothing stored = no rules = off. */
export function normalizeSettings(raw) {
  let stored = raw;
  if (typeof raw === 'string') {
    try { stored = JSON.parse(raw); } catch { stored = null; }
  }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) stored = {};
  const persisted = Object.keys(stored).length > 0;
  const list = asList(stored.rules).slice(0, MAX_RULES).map((r) => normalizeRule(r, null));
  let top = Math.max(0, Number(stored.seq) || 0, ...list.map((r) => ruleNumber(r.id)));
  const seen = new Set();
  const rules = [];
  for (const rule of list) {
    if (!rule.id || seen.has(rule.id)) { top += 1; rule.id = `r${top}`; }
    seen.add(rule.id);
    rules.push(rule);
  }
  return {
    v: SETTINGS_VERSION,
    seq: Math.max(Number(stored.seq) || 0, ...rules.map((r) => ruleNumber(r.id))),
    rules,
    persisted,
    updatedAt: str(stored.updatedAt),
    updatedBy: str(stored.updatedBy),
    history: asList(stored.history).filter((h) => h && typeof h === 'object').slice(0, HISTORY_LIMIT),
  };
}

/** A rule that acts on tickets: on, with categories and at least one learner. */
export const ruleReady = (rule) => Boolean(rule && rule.mode !== 'off' && asList(rule.categoryIds).length && asList(rule.learners).length);

/** The rule switched on whose categories cover the ticket (categories never overlap). */
export function ruleFor(settings, ticket = {}) {
  return (settings?.rules || []).find((r) => ruleReady(r) && categoryMatches(r.categoryIds, ticket)) || null;
}

export { ruleLabel };

/**
 * Checks one rule draft. Every problem is a plain sentence the admin sees.
 * `validTechIds` (people who can learn: active members) and `validCategoryIds`
 * are the workspace's own; omitted = not checked.
 */
export function validateRule(draft, { validTechIds = null, validCategoryIds = null } = {}) {
  const errors = [];
  const d = draft || {};
  if (!MODES.includes(d.mode)) errors.push('Mode must be Off, Shadow or Live');
  if (!ROUTINE_LEVELS.includes(d.maxLevel)) errors.push('Routine means basic, or basic and intermediate');
  const inRange = (v, [lo, hi]) => Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi;
  if (!inRange(d.oneInEvery, LIMITS.oneInEvery)) errors.push(`“1 in every …” must be a whole number from ${LIMITS.oneInEvery[0]} to ${LIMITS.oneInEvery[1]}`);
  if (!inRange(d.perWeek, LIMITS.perWeek)) errors.push(`The weekly limit per learner must be a whole number from ${LIMITS.perWeek[0]} to ${LIMITS.perWeek[1]}`);
  const end = d.end && typeof d.end === 'object' ? d.end : {};
  if (!END_KINDS.includes(end.kind)) errors.push('Say when learning ends: a level, a number of closed tickets, or a date');
  else if (end.kind === 'level' && !END_LEVELS.includes(end.level)) errors.push('Learning can end at basic, intermediate or advanced — never expert');
  else if (end.kind === 'closed' && !inRange(end.count, LIMITS.count)) errors.push(`The number of closed tickets must be from ${LIMITS.count[0]} to ${LIMITS.count[1]}`);
  else if (end.kind === 'date' && !isDate(end.date)) errors.push('Pick the date learning ends');

  const learners = asList(d.learners).map((l) => Number(l && typeof l === 'object' ? l.techId : l));
  if (learners.some((id) => !positiveInt(id))) errors.push('Every learner needs a person');
  if (new Set(learners).size !== learners.length) errors.push('A person is on the learner list twice');
  if (validTechIds && learners.some((id) => positiveInt(id) && !validTechIds.has(id))) errors.push('A learner is not an active member of this workspace');
  if (learners.length > MAX_LEARNERS) errors.push(`No more than ${MAX_LEARNERS} learners on one rule`);

  const cats = asList(d.categoryIds).map(Number);
  if (cats.some((c) => !positiveInt(c))) errors.push('A category could not be read');
  if (validCategoryIds && cats.some((c) => positiveInt(c) && !validCategoryIds.has(c))) errors.push('A category is not one of this workspace’s categories');
  if (cats.length > MAX_CATEGORIES) errors.push(`No more than ${MAX_CATEGORIES} categories`);
  if (d.mode !== 'off') {
    if (!cats.length) errors.push('Pick at least one category before switching it on');
    if (!learners.length) errors.push('Add at least one learner before switching it on');
  }
  return [...new Set(errors)];
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const learnerIds = (list) => asList(list).map((l) => l.techId);

/**
 * A save: `{ rule }` adds (no id) or changes one rule, `{ removeRuleId }`
 * removes one. A learner keeps the date they were added (`since`, which
 * "closed while learning" counts from); someone new gets `now`.
 * @returns {{ next, changes, errors, ruleId }}
 */
export function applyPatch(current, patch = {}, {
  by = null, now = new Date(), validTechIds = null, validCategoryIds = null, parentOf = new Map(), categoryNames = new Map(),
} = {}) {
  const rules = current?.rules || [];
  const at = now.toISOString();
  const label = (r) => ruleLabel(r, categoryNames);
  const refuse = (errors) => ({ next: current, changes: [], errors, ruleId: null });
  const p = patch && typeof patch === 'object' ? patch : {};
  const historyWith = (line) => [line, ...(current?.history || [])].slice(0, HISTORY_LIMIT);

  if (Object.prototype.hasOwnProperty.call(p, 'removeRuleId')) {
    const target = rules.find((r) => r.id === p.removeRuleId);
    if (!target) return refuse(['That rule is not there any more. Refresh the page']);
    const changes = [{ field: 'rule', from: label(target), to: 'removed' }];
    return {
      next: {
        ...current, rules: rules.filter((r) => r.id !== target.id), updatedAt: at, updatedBy: by || null, persisted: true,
        history: historyWith({ at, by: by || null, ruleId: target.id, rule: label(target), changes }),
      },
      changes,
      errors: [],
      ruleId: null,
    };
  }

  const input = p.rule && typeof p.rule === 'object' && !Array.isArray(p.rule) ? p.rule : null;
  if (!input) return refuse(['Nothing to change']);
  const existing = input.id ? rules.find((r) => r.id === input.id) || null : null;
  if (input.id && !existing) return refuse(['That rule is not there any more. Refresh the page']);
  if (!existing && rules.length >= MAX_RULES) return refuse([`No more than ${MAX_RULES} rules`]);

  const before = existing || defaultRule();
  const draft = { ...before };
  for (const field of RULE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(input, field)) draft[field] = input[field];
  }
  if (Object.prototype.hasOwnProperty.call(input, 'end')) draft.end = { ...before.end, ...(input.end && typeof input.end === 'object' ? input.end : {}) };
  const errors = validateRule(draft, { validTechIds, validCategoryIds });
  if (errors.length) return refuse(errors);

  const seq = Number(current?.seq) || 0;
  const id = existing ? existing.id : `r${seq + 1}`;
  const rule = normalizeRule({ ...draft, id }, id);
  // Learners keep the day they started; a newcomer starts now.
  const sinceOf = new Map(asList(before.learners).map((l) => [l.techId, l.since]));
  rule.learners = rule.learners.map((l) => ({ techId: l.techId, since: sinceOf.get(l.techId) || at }));
  rule.categoryIds.sort((a, b) => a - b);
  const overlap = overlapErrors(rule, rules.filter((r) => r.id !== id), { parentOf, categoryNames });
  if (overlap.length) return refuse(overlap);

  const changes = [];
  if (!existing) changes.push({ field: 'rule', from: null, to: 'added' });
  for (const field of RULE_FIELDS) {
    const a = field === 'learners' ? learnerIds(before.learners) : before[field];
    const b = field === 'learners' ? learnerIds(rule.learners) : rule[field];
    if (!same(a, b)) changes.push({ field, from: a, to: b });
  }
  if (rule.mode !== 'off' && (before.mode === 'off' || !before.enabledSince)) rule.enabledSince = at;
  else if (rule.mode === 'off') rule.enabledSince = null;
  else rule.enabledSince = before.enabledSince;
  rule.updatedAt = changes.length ? at : before.updatedAt;
  rule.updatedBy = changes.length ? (by || null) : before.updatedBy;

  const next = {
    ...current,
    v: SETTINGS_VERSION,
    seq: Math.max(seq, ruleNumber(id)),
    rules: existing ? rules.map((r) => (r.id === id ? rule : r)) : [...rules, rule],
    updatedAt: changes.length ? at : current?.updatedAt || null,
    updatedBy: changes.length ? (by || null) : current?.updatedBy || null,
    history: changes.length ? historyWith({ at, by: by || null, ruleId: id, rule: label(rule), changes }) : (current?.history || []),
    persisted: true,
  };
  return { next, changes, errors: [], ruleId: id };
}

/** What is written to app_settings (no derived fields). */
export function toStored(settings) {
  return {
    v: SETTINGS_VERSION,
    seq: Number(settings?.seq) || 0,
    rules: (settings?.rules || []).map((r) => ({
      id: r.id, name: r.name || '', mode: r.mode, categoryIds: r.categoryIds || [], learners: r.learners || [],
      maxLevel: r.maxLevel, oneInEvery: r.oneInEvery, expertsStepBack: r.expertsStepBack === true, perWeek: r.perWeek, end: r.end,
      enabledSince: r.enabledSince || null, updatedAt: r.updatedAt || null, updatedBy: r.updatedBy || null,
    })),
    updatedAt: settings?.updatedAt || null,
    updatedBy: settings?.updatedBy || null,
    history: (settings?.history || []).slice(0, HISTORY_LIMIT),
  };
}

// ---- the decision -------------------------------------------------------------

/** The ticket's priority id from the run, then the saved row (1 Low … 4 Urgent), or null. */
export function priorityOf(...candidates) {
  for (const c of candidates) {
    const n = Number(c);
    if ([1, 2, 3, 4].includes(n)) return n;
  }
  return null;
}

/** 'yyyy-MM-dd' of `now` in the workspace's zone. */
export const localDate = (now, timeZone) => formatInTimeZone(now, safeZone(timeZone), 'yyyy-MM-dd');

/**
 * Is this learner done for this ticket? The rule's end condition.
 * @returns {string|null} why they are finished, or null while still learning
 */
export function finishedReason(rule, { skillNum = 0, closedWhileLearning = 0, today = null } = {}) {
  const end = rule?.end || DEFAULTS.end;
  if (end.kind === 'level') return skillNum >= levelNum(end.level) ? `reached ${end.level}` : null;
  if (end.kind === 'closed') return closedWhileLearning >= end.count ? `closed ${end.count} while learning` : null;
  if (end.kind === 'date') return end.date && today && today > end.date ? `learning ended ${end.date}` : null;
  return null;
}

/**
 * The 1-in-N budget: counting this ticket, may a learner have it? The first
 * routine ticket of the week may; then one in every N. A ticket nobody could
 * take still counts as routine, so the next one catches up.
 */
export function turnAllowed({ eligibleSeen = 0, trained = 0, oneInEvery = DEFAULTS.oneInEvery, expertsStepBack = false } = {}) {
  if (expertsStepBack) return true;
  const n = Math.max(1, Number(oneInEvery) || 1);
  return trained < Math.ceil((eligibleSeen + 1) / n);
}

/**
 * The category on the rule that covers this ticket: the ticket's subcategory
 * when the rule names it, else its top category. Learning is measured per
 * category ON THE RULE (one definition for the pipeline and the progress view).
 */
export function ruleCategoryFor(rule, { categoryId = null, subcategoryId = null } = {}) {
  const set = new Set(asList(rule?.categoryIds).map(Number));
  if (subcategoryId && set.has(Number(subcategoryId))) return Number(subcategoryId);
  if (categoryId && set.has(Number(categoryId))) return Number(categoryId);
  return null;
}

/** Why this learner cannot take a ticket now, or null. Order = the most telling reason first. */
export function learnerOut(l, rule) {
  if (l.unknown) return l.unknown;
  if (l.active === false) return 'not active';
  if (l.finished) return `finished: ${l.finished}`;
  if (l.onLeave) return 'on leave';
  if (l.rejected) return 'handed this ticket back';
  if (l.working === false) return 'outside working hours';
  if ((l.turns || 0) >= rule.perWeek) return `had ${l.turns} of ${rule.perWeek} this week`;
  return null;
}

const lastOf = (l) => (Number.isFinite(l.lastTrainedAt) ? l.lastTrainedAt : -Infinity);
/** Fair turns, then the least experienced, then the lightest day, then the longest wait, then id. */
export function orderLearners(list) {
  return [...list].sort((a, b) => (a.turns || 0) - (b.turns || 0)
    || (a.skill?.num || 0) - (b.skill?.num || 0)
    || (a.closedHere || 0) - (b.closedHere || 0)
    || (a.today || 0) - (b.today || 0)
    || lastOf(a) - lastOf(b)
    || a.techId - b.techId);
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const skillWords = (l) => (l.skill?.level ? `is ${l.skill.level}` : 'has no skill here yet');

/**
 * The whole decision for one ticket.
 *
 * @param {object} p
 * @param {object} p.rule            the normalised rule
 * @param {string|null} p.requiredLevel  what the AI judged the request needs
 * @param {number|null} p.priorityId
 * @param {{techId:number, techName?:string}|null} p.pick  who the ticket goes to without this rule (AI, share or follow-up)
 * @param {Array} p.learners  one per learner on the rule:
 *   { techId, techName, active, onLeave, working, rejected, turns, skill:{level,num}|null,
 *     closedHere, closedWhileLearning, today, lastTrainedAt, finished }
 * @param {{eligibleSeen:number, trained:number}} p.cadence  this week, before this ticket
 * @param {string} [p.categoryName]  the ticket's category, for the sentence
 * @returns {{ outcome, eligible:boolean, techId:number|null, techName:string|null, sentence:string, considered:Array }}
 */
export function decide({ rule, requiredLevel = null, priorityId = null, pick = null, learners = [], cadence = {}, categoryName = null }) {
  const need = normalizeLevel(requiredLevel);
  const cat = categoryName || 'this category';
  const result = (outcome, extra = {}) => ({
    outcome, eligible: ELIGIBLE_OUTCOMES.includes(outcome), techId: null, techName: null, considered: [], ...extra,
  });
  if (priorityId && priorityId >= PRIORITY_FLOOR) {
    return result(OUTCOMES.PRIORITY, { sentence: `${PRIORITY_WORDS[priorityId] || 'High'} priority: never a training ticket, so it is handled as usual.` });
  }
  if (!need) return result(OUTCOMES.NO_LEVEL, { sentence: 'No level was judged for this request, so it stays with the usual pick.' });
  if (levelNum(need) > levelNum(rule.maxLevel)) {
    return result(OUTCOMES.NOT_ROUTINE, { sentence: `Needs ${need}: more than a learner takes on (${rule.maxLevel === 'basic' ? 'basic only' : 'basic or intermediate'}), so it stays with someone experienced.` });
  }

  const considered = orderLearners(learners).map((l) => ({
    techId: l.techId,
    name: l.techName || null,
    level: l.skill?.level || null,
    closed: l.closedHere || 0,
    closedWhileLearning: l.closedWhileLearning || 0,
    turns: l.turns || 0,
    today: l.today || 0,
    out: learnerOut(l, rule),
  }));

  const pickId = Number(pick?.techId) || null;
  const pickLearner = pickId ? learners.find((l) => l.techId === pickId && l.active !== false && !l.finished) : null;
  if (pickLearner) {
    return result(OUTCOMES.KEPT, {
      techId: pickLearner.techId,
      techName: pickLearner.techName || null,
      considered,
      sentence: `Needs ${need}: ${pickLearner.techName || 'the pick'} is learning ${cat} and already has it. Nothing changes, and it does not use a training turn.`,
    });
  }

  const trained = Number(cadence.trained) || 0;
  const eligibleSeen = Number(cadence.eligibleSeen) || 0;
  if (!turnAllowed({ eligibleSeen, trained, oneInEvery: rule.oneInEvery, expertsStepBack: rule.expertsStepBack })) {
    return result(OUTCOMES.NOT_TURN, {
      considered,
      sentence: `Needs ${need}: routine, but not a learner’s turn — ${trained} of ${plural(eligibleSeen, 'routine ticket')} this week already went to learners (1 in ${rule.oneInEvery}).`,
    });
  }

  const pool = considered.filter((c) => !c.out);
  if (!pool.length) {
    const why = considered.map((c) => `${c.name || `Technician ${c.techId}`} ${c.out}`).join('; ');
    return result(OUTCOMES.NO_LEARNER, { considered, sentence: `Needs ${need}: routine, but no learner can take it now${why ? ` (${why})` : ''}.` });
  }
  const chosen = learners.find((l) => l.techId === pool[0].techId);
  const name = chosen.techName || `Technician ${chosen.techId}`;
  const turn = (chosen.turns || 0) + 1;
  return result(OUTCOMES.TRAINED, {
    techId: chosen.techId,
    techName: chosen.techName || null,
    considered,
    sentence: `Cross-training: ${name} is learning ${cat}. This request needs ${need}; ${name} ${skillWords(chosen)} (${plural(chosen.closedHere || 0, 'ticket')} closed here), training ticket ${turn} of ${rule.perWeek} this week.`,
  });
}

/** The small record kept on the run (`recommendation.crossTraining`) — what the Cross-training tab reads. */
export function recordFor(result, {
  rule, mode, applied = false, requiredLevel = null, requiredLevelReason = null, priorityId = null, category = null,
  from = null, aiPick = null, cadence = null, period = null, now = new Date(),
} = {}) {
  return {
    v: RECORD_VERSION,
    at: new Date(now).toISOString(),
    mode,
    applied: applied === true,
    ruleId: rule?.id || null,
    outcome: result.outcome,
    eligible: result.eligible === true,
    requiredLevel: normalizeLevel(requiredLevel),
    requiredLevelReason: requiredLevelReason ? String(requiredLevelReason).slice(0, 400) : null,
    priorityId: priorityId || null,
    category: category || null,
    routine: ROUTINE_OUTCOMES.includes(result.outcome),
    pick: result.techId && PICK_OUTCOMES.includes(result.outcome) ? { techId: result.techId, name: result.techName || null } : null,
    from: from?.techId ? { techId: Number(from.techId), name: from.techName || from.name || null, source: from.source || 'ai' } : null,
    aiPick: aiPick?.techId ? { techId: Number(aiPick.techId), name: aiPick.techName || aiPick.name || null } : null,
    cadence: cadence ? {
      eligibleSeen: Number(cadence.eligibleSeen) || 0, trained: Number(cadence.trained) || 0,
      oneInEvery: rule?.oneInEvery ?? null, expertsStepBack: rule?.expertsStepBack === true, perWeek: rule?.perWeek ?? null,
    } : null,
    period: period ? { key: period.key, start: period.start.toISOString() } : null,
    learners: (result.considered || []).slice(0, MAX_LEARNERS),
    sentence: result.sentence || null,
  };
}

/**
 * Live in a suggest-only workspace: the learner is suggested first, with the
 * reason; the list as it stood (the share rule's or the AI's first choice
 * first) follows. The learner keeps the AI's notes on them, if listed.
 */
export function promoteSuggestion(recommendations, { techId, techName, sentence }) {
  const list = Array.isArray(recommendations) ? recommendations : [];
  const id = Number(techId);
  const theirs = list.find((r) => Number(r?.techId) === id) || null;
  const rest = list.filter((r) => Number(r?.techId) !== id);
  const first = {
    ...(theirs || {}),
    rank: 1,
    techId: id,
    techName: techName || theirs?.techName || `Technician ${id}`,
    score: Number.isFinite(Number(theirs?.score)) ? Number(theirs.score) : (Number(list[0]?.score) || 0),
    reasoning: theirs?.reasoning ? `${sentence} ${theirs.reasoning}` : sentence,
    source: 'cross_training',
  };
  return [first, ...rest.map((r, i) => ({ ...r, rank: i + 2 }))];
}

// ---- the report -----------------------------------------------------------------

/**
 * Counts over the runs the rule looked at (latest run per ticket). `holderId`
 * is who really holds the ticket now.
 */
export function summarizeRuns(runs = []) {
  const tally = {
    total: runs.length, eligible: 0, trained: 0, kept: 0, notTurn: 0, noLearner: 0, notRoutine: 0, noLevel: 0, priority: 0, yielded: 0,
    trainingHeld: 0, byLevel: {},
  };
  for (const r of runs) {
    const ct = r.crossTraining || {};
    if (ROUTINE_OUTCOMES.includes(ct.outcome)) tally.eligible += 1;
    if (ct.outcome === OUTCOMES.TRAINED) tally.trained += 1;
    else if (ct.outcome === OUTCOMES.KEPT) tally.kept += 1;
    else if (ct.outcome === OUTCOMES.NOT_TURN) tally.notTurn += 1;
    else if (ct.outcome === OUTCOMES.NO_LEARNER) tally.noLearner += 1;
    else if (ct.outcome === OUTCOMES.NOT_ROUTINE) tally.notRoutine += 1;
    else if (ct.outcome === OUTCOMES.NO_LEVEL) tally.noLevel += 1;
    else if (ct.outcome === OUTCOMES.PRIORITY) tally.priority += 1;
    else if (ct.outcome === OUTCOMES.YIELDED) tally.yielded += 1;
    if (ct.pick?.techId && r.holderId && Number(ct.pick.techId) === Number(r.holderId)) tally.trainingHeld += 1;
    if (ct.requiredLevel) tally.byLevel[ct.requiredLevel] = (tally.byLevel[ct.requiredLevel] || 0) + 1;
  }
  return tally;
}

/** Monday 'yyyy-MM-dd' of the week `date` ('yyyy-MM-dd') falls in. */
export function weekOf(date) {
  const d = new Date(`${date}T00:00:00Z`);
  const dow = d.getUTCDay() || 7;
  return addDaysStr(date, 1 - dow);
}

/** The last `weeks` Mondays, oldest first, ending with this week's. */
export function lastWeeks(today, weeks = 8) {
  const thisWeek = weekOf(today);
  const out = [];
  for (let i = weeks - 1; i >= 0; i -= 1) out.push(addDaysStr(thisWeek, -7 * i));
  return out;
}

/**
 * The best skill a learner holds in one of the rule's categories: the row for
 * the category itself, else the highest row in its subcategories.
 * @param {Array<{categoryId, level, auto, updatedAt, createdAt}>} rows  the learner's rows
 * @param {number} categoryId
 * @param {Map<number, number[]>} subsOf  category → its subcategory ids
 */
export function skillInCategory(rows, categoryId, subsOf = new Map()) {
  const own = rows.find((r) => r.categoryId === categoryId);
  if (own) return { ...own, num: levelNum(own.level), inSubcategory: false };
  const subs = new Set(subsOf.get(categoryId) || []);
  const best = rows.filter((r) => subs.has(r.categoryId)).sort((a, b) => levelNum(b.level) - levelNum(a.level))[0];
  return best ? { ...best, num: levelNum(best.level), inSubcategory: true } : null;
}

export default {
  MODES, ROUTINE_LEVELS, END_KINDS, END_LEVELS, RULE_FIELDS, OUTCOMES, DEFAULTS,
  defaultRule, defaultSettings, normalizeRule, normalizeSettings, validateRule, applyPatch, toStored, ruleReady, ruleFor,
  priorityOf, localDate, finishedReason, turnAllowed, learnerOut, orderLearners, decide, recordFor, promoteSuggestion,
  summarizeRuns, weekOf, lastWeeks, skillInCategory,
};
