import prisma from './prisma.js';
import logger from '../utils/logger.js';
import statusService from './statusService.js';
import businessCalendarService from './businessCalendarService.js';
import assigneeAwayService from './assigneeAwayService.js';
import { ConflictError, NotFoundError, ValidationError } from '../utils/errors.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import { decodeEntities, htmlToPlainText } from '../utils/htmlText.js';
import {
  DETECTION_RULES, HR_SENDERS, NOTICE_EFFECT, classifyHrNotice, localDate, newHireFields, normalizePersonName, stripSecrets,
} from '../utils/hrNoticeClassifier.js';

/**
 * HR lifecycle — Onboarding / Offboarding (plans/HR_LIFECYCLE_PLAN.md, QA 10-01 #8).
 *
 * The HR notice ticket is the parent of a "family": TP-born child tickets
 * (Laptop, Phone, iPad, Disable Account, Decommissioning Account for a
 * departure; Laptop + Workstation for a new hire) linked parent/child, with
 * due dates from the notice and default assignees from Settings. Change
 * notices move every open member's due date, cancellations close the family,
 * the NH automation's tickets are linked, never duplicated.
 *
 * Ships disabled. Per workspace: mode off | observe | live.
 *   off      nothing happens (the default; no settings row = off)
 *   observe  every handled notice writes ONE hr_lifecycle_events row holding
 *            the family it would have built — no ticket is touched
 *   live     the family is built and kept in step
 *
 * Where the section exists at all: HR_LIFECYCLE_WORKSPACE_IDS (comma list,
 * default "1" = IT). Other workspaces get 404 from the routes and the creation
 * hook returns at once.
 *
 * Everything here is best-effort from the ticket-creation hook: a failure is
 * recorded as an event with outcome 'failed' and never reaches the caller.
 * New-table reads degrade to "nothing" while the hand-applied migration is
 * missing (Promise.resolve().then(...).catch()).
 */

export const HR_LIFECYCLE_MODES = Object.freeze(['off', 'observe', 'live']);
const TERMINAL_BASE_STATUSES = ['Resolved', 'Closed'];
export const TEMPLATE_NAMES = Object.freeze(['offboarding_standard', 'offboarding_after_fact', 'onboarding']);
export const TEMPLATE_LABELS = Object.freeze({
  offboarding_standard: 'Offboarding',
  offboarding_after_fact: 'Offboarding — after the fact',
  onboarding: 'Onboarding',
});
const PARK_ACTOR = Object.freeze({ name: 'Ticket Pulse (HR notice)', role: 'automation' });
export const HR_LIFECYCLE_ACTOR = Object.freeze({ name: 'Ticket Pulse (Onboarding)', role: 'automation' });

/** Only tickets created in the last few days start anything (history backfills must not). */
const RECENT_DAYS = 3;
const MAX_CHILDREN = 12;
const MAX_BODY_CHARS = 6000;
const DUE_LOCAL_TIME = '17:00:00';
const MAX_ASSIGNEES = 6;
// Organise now: how far back existing child / NH tickets are looked for.
const ADOPT_LOOKBACK_DAYS = 180;
const CANDIDATE_LIMIT = 40;

// Seeded from today's routing (research §3 "Assignees"): accounts go to the
// identity/M365 owner, the phone to the phone owner, devices to the office
// tech (blank = normal AI routing). Names resolve to technicians in the
// workspace when settings are first shown; nothing is stored until saved.
const DEFAULT_TEMPLATES = Object.freeze({
  offboarding_standard: [
    { key: 'laptop', title: 'Laptop', dueOffsetDays: 0 },
    { key: 'phone', title: 'Phone', dueOffsetDays: 0, assigneeHint: 'Gaby Tonnova' },
    { key: 'ipad', title: 'iPad', dueOffsetDays: 0 },
    { key: 'disable_account', title: 'Disable Account', dueOffsetDays: 0, assigneeHint: 'Muhammad Shahidullah' },
    { key: 'decommission_account', title: 'Decommissioning Account', dueOffsetDays: 7, assigneeHint: 'Muhammad Shahidullah' },
  ],
  // QA 11-05 #6: after the fact, a child's offset is BUSINESS days after the
  // notice (the last day is already past), five by default.
  offboarding_after_fact: [
    { key: 'laptop', title: 'Laptop', dueOffsetDays: 5 },
    { key: 'phone', title: 'Phone', dueOffsetDays: 5, assigneeHint: 'Gaby Tonnova' },
    { key: 'ipad', title: 'iPad', dueOffsetDays: 5 },
  ],
  // Vahid, 27 Oct 2026: the team works a new hire as User Creation (the
  // account, due a week before the start) then Laptop and Workstation Setup.
  // The keys stay 'laptop' / 'workstation': saved settings and wake rules
  // point at them.
  onboarding: [
    { key: 'laptop', title: 'User Creation', dueOffsetDays: -7 },
    { key: 'workstation', title: 'Laptop and Workstation Setup', dueOffsetDays: 0 },
  ],
});
// The onboarding child that takes in the NH automation's tickets (NH Laptop
// and NH Workstation are both the hardware setup).
const NH_CHILD_KEY = 'workstation';
const DEFAULT_PARENT_HINT = 'Vahid Haeri';

// QA 12-08 #1 — the account work of a departure.
//   Planned (HR's notice arrives BEFORE the last day): ONE account task covers
//   disabling (on the last day, as the Disable Account child was) and then
//   decommissioning (Phase II). It is built from the two template rows
//   (disable_account for its people, category, due date and sleep;
//   decommission_account for the Phase II offset) and stored under its own
//   key, so the Settings lists stay as they are.
//   After the fact (on or after the last day, or "effective immediately"):
//   the account was disabled outside Ticket Pulse already, so only Phase II is
//   created. It has NO due date: it waits for HR to say when (firings). Its
//   people and category come from the decommission row of the standard list.
// family.details.accountPlan ('combined' | 'phase2') marks the families made
// this way; families made before it keep their two account children as they are.
export const ACCOUNT_KEY = 'account';
export const PHASE2_KEY = 'decommission_account';
export const ACCOUNT_TITLE = 'Account: disable and decommission';
export const PHASE2_TITLE = 'Phase II (decommission)';
const PHASE2_SUBJECT_TAIL = 'after-the-fact exit, confirm timing with HR';
const DECOMMISSION_STEP = 'retrieve licenses, remove from groups, and complete the other offboarding actions';

// QA 12-08 #2 — a departure date that moves keeps each owner, unless the owner
// is away on the new date (or the ticket's new due date), or the new date is
// more than this many days after the change (nobody knows who is in by then).
export const OWNER_KEEP_WINDOW_DAYS = 14;

// Phase II creation by the sweep / a switch: one run at a time (a claim older
// than this may be taken over) and a cap on tries, then it is left for a person.
const PHASE2_CLAIM_MS = 10 * 60e3;
export const PHASE2_MAX_TRIES = 6;
// The parent of an after-the-fact family keeps its due date (QA 12-08 review: no pushes).
const PARENT_WAITS_TEXT = 'This ticket closes after Phase II; its due date is left as it is, so move it by hand if HR takes longer.';

const isoDayGap = (from, to) => Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400e3);

/**
 * QA 12-08 #2 — what a moved departure date does to one ticket's owner. Pure.
 *   assigneeId  the owner now (none → 'none': unassigned tickets behave as before)
 *   changeDate  the local date of the change (the change notice's day)
 *   newDate     the new last day / contract end date
 *   dueDate     the ticket's new due date
 *   offDates    the days (yyyy-MM-dd) the owner has an approved full-day leave
 * Returns { action: 'none' } | { action: 'keep' }
 *       | { action: 'reassign', why: 'away', awayOn } | { action: 'reassign', why: 'far', days }.
 */
export function ownerOnDateMove({ assigneeId = null, changeDate = null, newDate = null, dueDate = null, offDates = null } = {}) {
  if (!assigneeId) return { action: 'none' };
  const off = offDates instanceof Set ? offDates : new Set(offDates || []);
  const awayOn = [newDate, dueDate].filter(Boolean).find((d) => off.has(d)) || null;
  if (awayOn) return { action: 'reassign', why: 'away', awayOn };
  if (newDate && changeDate) {
    const days = isoDayGap(changeDate, newDate);
    if (days > OWNER_KEEP_WINDOW_DAYS) return { action: 'reassign', why: 'far', days };
  }
  return { action: 'keep' };
}

// QA 11-05b #1 (product decision): the parent (master) of an offboarding is due THREE
// BUSINESS days after the last day (after the fact: after the notice), on the
// workspace business calendar. Stored in the templates JSON as
// `__parent.dueBusinessDays`. 4.3.48 stored `__parent.dueOffsetDays` in
// calendar days (default 7); that number is never read as business days — a
// row that only has it reads the new default until it is saved again.
export const DEFAULT_PARENT_DUE_DAYS = 3;
export const DEFAULT_AFTER_FACT_BUSINESS_DAYS = 5;
const MAX_PARENT_DUE_DAYS = 30;
const PARENT_KEY = '__parent'; // { dueBusinessDays } — its presence also marks settings saved under the 11-05 due rules
const NOTICE_CATEGORY_KEY = '__noticeCategories';

// QA 11-05 #5: the category every family ticket gets, as the team already
// files them. Defaults are names (resolved in the workspace's own taxonomy);
// what is saved is ids. A person's choice on a ticket is never overwritten.
export const TEMPLATE_CATEGORY_FIT = 'template';
export const TEMPLATE_CATEGORY_NOTE = 'Set from the onboarding/offboarding template';
const OO = 'Onboarding & Offboarding';
const CATEGORY_HINTS = Object.freeze({
  offboarding: {
    laptop: [OO, 'Hardware Return / Collection'],
    phone: [OO, 'Hardware Return / Collection'],
    ipad: [OO, 'Hardware Return / Collection'],
    disable_account: [OO, 'Account Decommissioning'],
    decommission_account: [OO, 'Account Decommissioning'],
  },
  // Product decision (11-05): User Creation follows the team's habit (New
  // Hire Workstation); Onboarding is the alternative.
  onboarding: {
    laptop: [OO, 'New Hire Workstation'],
    workstation: [OO, 'New Hire Workstation'],
  },
});
export const NOTICE_CATEGORY_GROUPS = Object.freeze(['departure', 'new_hire', 'transfer', 'leave']);
export const NOTICE_CATEGORY_LABELS = Object.freeze({
  departure: 'Departure notices and offboarding master tickets', new_hire: 'New-hire notices and onboarding master tickets', transfer: 'Transfer notices', leave: 'Leave notices',
});
const NOTICE_CATEGORY_HINTS = Object.freeze({
  departure: [OO, 'Offboarding'],
  new_hire: [OO, 'Onboarding'],
  transfer: [OO, 'Onboarding'],
  leave: ['Service Desk & Routing', 'Non-actionable Notifications'],
});
/** classifyHrNotice type → the notice category group (NH automation tickets are not notices). */
export const NOTICE_TYPE_GROUP = Object.freeze({
  departure: 'departure',
  departure_date_change: 'departure',
  contract_end_change: 'departure',
  departure_cancelled: 'departure',
  new_hire: 'new_hire',
  start_date_change: 'new_hire',
  new_hire_office_change: 'new_hire',
  new_hire_cancelled: 'new_hire',
  transfer: 'transfer',
  leave: 'leave',
  leave_change: 'leave',
});
const templateFamily = (name) => (name === 'onboarding' ? 'onboarding' : 'offboarding');

// New hires by office (Vahid, 8 Oct 2026): the Laptop and Workstation of a new
// hire go to ONE person from the list of the hire's office, in turn. An office
// matches when the notice's office contains one of its terms. Offices with no
// list are "fair grab": everybody on the fallback list takes turns.
const DEFAULT_OFFICE_ROUTING = Object.freeze([
  { key: 'vancouver', label: 'Vancouver and vicinity', match: ['Vancouver', 'Kamloops', 'Victoria'], hints: ['Adrian Lo', 'Soheil Nasiri', 'Reza Zaim', 'Marcus Blackstock'] },
  { key: 'toronto', label: 'Toronto and Kingston', match: ['Toronto', 'Kingston'], hints: ['Andrew Fong'] },
  { key: 'calgary', label: 'Calgary and Edmonton', match: ['Calgary', 'Edmonton'], hints: ['Andrii Grynik', 'Alexey Lavrenyuk'] },
  { key: 'ottawa', label: 'Ottawa and Montreal', match: ['Ottawa', 'Montreal'], hints: ['Anton Kuzmychev', 'Seifeddine Reguige'] },
  { key: 'halifax', label: 'Halifax', match: ['Halifax'], hints: ['Sam Khadem'] },
]);
const ROUTING_KEY = '__officeRouting'; // lives inside the templates JSON (no migration)
// QA 10-22 #6/#7: when onboarding tickets wake (also inside the templates JSON).
const WAKE_KEY = '__wakeRules';
const DEFAULT_LEAD_DAYS = 21;
const MAX_LEAD_DAYS = 120;
const MAX_WAKE_RULES = 20;
const MAX_OFFICES = 20;
const MAX_FALLBACK = 20;

// The intro line of each child (FreshService wording the team already knows).
const CHILD_INTRO = {
  laptop: { offboarding: 'Please take the necessary steps to retrieve the laptop from the following user.', onboarding: 'Please create the user account for the following new hire.' },
  phone: { offboarding: 'Please take the necessary steps to retrieve the phone from the following user.', onboarding: 'Please set up a phone for the following new hire.' },
  ipad: { offboarding: 'Please take the necessary steps to retrieve the iPad from the following user.', onboarding: 'Please set up an iPad for the following new hire.' },
  disable_account: { offboarding: 'Please proceed with disabling the account of the following user.' },
  decommission_account: { offboarding: 'Please proceed with the decommissioning of the following user by retrieving licenses, removing from groups, and completing other necessary offboarding actions.' },
  [ACCOUNT_KEY]: { offboarding: 'Please disable the account of the following user, then decommission it (Phase II), in this order.' },
  workstation: { onboarding: 'Please set up the laptop and the workstation for the following new hire. Contact the admin team to get the desk number.' },
};

// Intros the onboarding children had before 27 Oct 2026 (a renamed child's
// body is rewritten only while it still holds one of these).
const OLD_CHILD_INTRO = {
  laptop: { onboarding: 'Please set up a laptop for the following new hire.' },
  workstation: { onboarding: 'Please contact the admin team to get the desk number and set up the workstation for the following new hire.' },
};

const FAMILY_KIND_LABEL = {offboarding: 'offboarding', onboarding: 'onboarding' };

// ---------------------------------------------------------------- helpers

export function availableWorkspaceIds() {
  const raw = process.env.HR_LIFECYCLE_WORKSPACE_IDS ?? '1';
  return new Set(String(raw).split(',').map((v) => Number(v.trim())).filter((n) => Number.isInteger(n) && n > 0));
}

export function isAvailable(workspaceId) {
  return availableWorkspaceIds().has(Number(workspaceId));
}

/** A child's people: the stored list, else the single legacy assignee. */
export function assigneeIds(item) {
  const raw = Array.isArray(item?.assigneeTechIds) && item.assigneeTechIds.length
    ? item.assigneeTechIds
    : (item?.assigneeTechId ? [item.assigneeTechId] : []);
  return [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
}

const idList = (list) => [...new Set((Array.isArray(list) ? list : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];

/** Stored office routing → clean shape, or null when nothing usable is stored. */
function normalizeRouting(v) {
  if (!v || typeof v !== 'object' || !Array.isArray(v.offices)) return null;
  return {
    offices: v.offices.map((o) => ({
      key: String(o.key || ''),
      label: String(o.label || ''),
      match: (Array.isArray(o.match) ? o.match : []).map((m) => String(m).trim()).filter(Boolean),
      assigneeTechIds: idList(o.assigneeTechIds),
    })).filter((o) => o.key && o.label),
    fallbackTechIds: idList(v.fallbackTechIds),
  };
}

const leadOrNull = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= MAX_LEAD_DAYS ? n : null;
};

/** Stored wake settings → clean shape, or null when nothing usable is stored. */
function normalizeWake(v) {
  if (!v || typeof v !== 'object') return null;
  return {
    leadDays: leadOrNull(v.leadDays) || DEFAULT_LEAD_DAYS,
    holidayAware: v.holidayAware === true,
    rules: (Array.isArray(v.rules) ? v.rules : []).map((r) => ({
      key: String(r?.key || ''),
      titleMatch: (Array.isArray(r?.titleMatch) ? r.titleMatch : []).map((m) => String(m).trim()).filter(Boolean),
      items: (Array.isArray(r?.items) ? r.items : []).map(String).filter(Boolean),
      leadDays: leadOrNull(r?.leadDays),
    })).filter((r) => r.key && r.leadDays),
  };
}

/**
 * Days before the start an onboarding ticket wakes (QA 10-22 #7): the
 * workspace lead, or the longest lead of every rule that matches the hire's
 * job title (blank = everyone) and this child (no children listed = all of
 * the family, the HR notice too).
 */
export function onboardingLeadDays(wake, { title = null, templateKey = null } = {}) {
  const w = normalizeWake(wake) || { leadDays: DEFAULT_LEAD_DAYS, rules: [] };
  const jobTitle = String(title || '').toLowerCase();
  let lead = w.leadDays;
  for (const rule of w.rules) {
    const titleOk = !rule.titleMatch.length || rule.titleMatch.some((m) => jobTitle.includes(m.toLowerCase()));
    const itemOk = !rule.items.length || (templateKey && rule.items.includes(templateKey));
    if (titleOk && itemOk) lead = Math.max(lead, rule.leadDays);
  }
  return lead;
}

const soft = (fn, fallback = null) => Promise.resolve().then(fn).catch((err) => {
  logger.debug?.(`HR lifecycle read degraded: ${err.message}`);
  return fallback;
});

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Number(days || 0));
  return d.toISOString().slice(0, 10);
}

/** 17:00 local on `iso` in the workspace time zone, as an ISO instant. */
export function dueInstant(iso, timeZone = 'America/Vancouver') {
  if (!iso) return null;
  let offset = 'Z';
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(new Date(`${iso}T12:00:00Z`));
    const name = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT';
    const m = name.match(/GMT([+-]\d{2}):?(\d{2})?/);
    if (m) offset = `${m[1]}:${m[2] || '00'}`;
  } catch { /* UTC */ }
  return new Date(`${iso}T${DUE_LOCAL_TIME}${offset}`).toISOString();
}

const dateOnly = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);

/**
 * QA 11-05 #6 — the local date a family ticket is due (17:00 that day).
 *
 * Offboarding:
 *   parent                 parentDueOffsetDays (3) BUSINESS days after the
 *                          last day; after the fact the last day is past, so
 *                          3 business days after the notice (QA 11-05b #1)
 *   child, standard        last day + its offset (calendar days), as before
 *   child, after the fact  its offset in BUSINESS days after the notice
 *                          (workspace calendar: Settings → Business Hours &
 *                          Holidays; none = Monday to Friday)
 *   `floor` (a local date, normally today): a due date on or before it — past,
 *   or "today at 5 PM" — becomes the next business day, so nothing is ever
 *   created already overdue.
 * Onboarding: unchanged (start date + offset; the parent on the start date).
 */
export function familyDueDate({
  kind, afterTheFact = false, role = 'child', offsetDays = 0, date = null, noticeDate = null,
  parentDueOffsetDays = DEFAULT_PARENT_DUE_DAYS, calendar = null, floor = null,
}) {
  const base = date ? (noticeDate && date < noticeDate ? noticeDate : date) : (afterTheFact ? noticeDate : null);
  if (kind !== 'offboarding') {
    if (!base) return null;
    return role === 'parent' ? base : addDays(base, offsetDays || 0);
  }
  let due = null;
  if (role === 'parent') due = base ? businessCalendarService.addBusinessDays(base, parentDueOffsetDays ?? DEFAULT_PARENT_DUE_DAYS, calendar) : null;
  else if (afterTheFact && noticeDate) due = businessCalendarService.addBusinessDays(noticeDate, offsetDays || 0, calendar);
  else due = base ? addDays(base, offsetDays || 0) : null;
  if (due && floor && due <= floor) due = businessCalendarService.nextBusinessDate(floor, calendar);
  return due;
}

/** Category hint [parent name, sub name] → { categoryId, subcategoryId } in this taxonomy (nulls when absent). */
export function resolveCategoryHint(hint, categories = []) {
  if (!Array.isArray(hint) || !hint[0]) return { categoryId: null, subcategoryId: null };
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const top = categories.find((c) => !c.parentId && same(c.name, hint[0]));
  if (!top) return { categoryId: null, subcategoryId: null };
  const sub = hint[1] ? categories.find((c) => c.parentId === top.id && same(c.name, hint[1])) : null;
  return { categoryId: top.id, subcategoryId: sub?.id ?? null };
}

const catPair = (v) => ({
  categoryId: Number(v?.categoryId) > 0 ? Number(v.categoryId) : null,
  subcategoryId: Number(v?.categoryId) > 0 && Number(v?.subcategoryId) > 0 ? Number(v.subcategoryId) : null,
});
const hasOwn = (o, k) => Boolean(o) && Object.prototype.hasOwnProperty.call(o, k);

/**
 * A notice as plain text: its stored text (entities decoded once, as on any
 * display since 4.4.79), else its HTML read the way a mail client reads it.
 * One shared converter (utils/htmlText.js) instead of the &nbsp; / &amp; only
 * replacements this file had, which left &quot; and the rest as codes.
 */
function noticeText(ticket) {
  if (ticket?.descriptionText) return decodeEntities(String(ticket.descriptionText));
  return htmlToPlainText(String(ticket?.description || ''));
}

function plainBody(ticket) {
  return stripSecrets(noticeText(ticket)).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_BODY_CHARS);
}

/** label → value of a new-hire notice's fields (Start Date, Employee Status, Location, …). */
function noticeFieldMap(ticket) {
  return new Map(newHireFields(noticeText(ticket)).map((f) => [f.label, f.value]));
}

const SAFE_LINKS_HOST = /(^|\.)safelinks\.protection\.outlook\.com$/i;

/**
 * QA 12-16 #1: the BambooHR record a new-hire notice links to ("View Employee
 * Record"), or null. The notice's HTML carries it Safe Links-wrapped
 * (…safelinks.protection.outlook.com/?url=<the BambooHR link>&data=…); the
 * wrapper is taken off, and only an https link on a *.bamboohr.com host is
 * kept, so a forwarded or edited notice cannot put another site's link on the
 * account ticket. The first such "employee record" link wins.
 */
export function employeeRecordUrl(html) {
  const source = String(html || '');
  if (!/employee\s+record/i.test(source)) return null;
  const anchor = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  for (const m of source.matchAll(anchor)) {
    if (!/employee\s+record/i.test(htmlToPlainText(m[2]))) continue;
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[1]);
    const raw = href ? decodeEntities(href[1] ?? href[2] ?? href[3] ?? '').trim() : '';
    let url;
    try { url = new URL(raw); } catch { continue; }
    if (SAFE_LINKS_HOST.test(url.hostname) && url.searchParams.get('url')) {
      try { url = new URL(url.searchParams.get('url')); } catch { continue; }
    }
    if (url.protocol !== 'https:' || !/\.bamboohr\.com$/i.test(url.hostname) || url.username || url.password) continue;
    return url.toString();
  }
  return null;
}

/**
 * QA 12-16 #2: the Active Directory name BGC would give a new hire — first
 * initial and every last name, letters only, accents off, each part capitalised
 * ("Mira Santos Oliveira" → "MSantosOliveira", "Zoë O'Brien-Hale" → "ZOBrienHale").
 * A suggestion only (the rule matches most, not all, staff names); null when
 * the name has no first and last part.
 * Review round 1: letters with no accent to drop are spelled out (ł → l,
 * ß → ss, …), a nickname in brackets, a middle initial and a suffix (Jr, Sr,
 * II, III, IV) are left out: "Łukasz Nowak" → "LNowak", "Dana J. Quill" → "DQuill".
 */
const AD_LETTERS = Object.freeze({
  ł: 'l', Ł: 'L', ø: 'o', Ø: 'O', æ: 'ae', Æ: 'Ae', œ: 'oe', Œ: 'Oe', ß: 'ss', đ: 'd', Đ: 'D', þ: 'th', Þ: 'Th', ð: 'd', Ð: 'D', ı: 'i',
});
const AD_SUFFIX = /^(?:jr|sr|ii|iii|iv)$/i;

export function expectedAdName(name) {
  const words = String(name || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[łŁøØæÆœŒßđĐþÞðÐı]/g, (ch) => AD_LETTERS[ch] || ch)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .split(/[\s,]+/)
    .map((p) => p.replace(/[^A-Za-z'-]/g, ''))
    .filter((p) => /[A-Za-z]/.test(p));
  // The first name stays even when it is an initial; later initials and suffixes go.
  const parts = words.filter((p, i) => i === 0 || (p.replace(/[^A-Za-z]/g, '').length > 1 && !AD_SUFFIX.test(p)));
  if (parts.length < 2) return null;
  // "McDonald" keeps its inner capital; "SMITH" and "smith" both read "Smith".
  const cap = (s) => {
    const rest = s.slice(1);
    return s.charAt(0).toUpperCase() + (rest === rest.toUpperCase() || rest === rest.toLowerCase() ? rest.toLowerCase() : rest);
  };
  const first = parts[0].replace(/[^A-Za-z]/g, '').charAt(0).toUpperCase();
  const last = parts.slice(1)
    .map((p) => p.split(/[-']/).filter(Boolean).map(cap).join(''))
    .join('');
  return first && last ? `${first}${last}` : null;
}

/** An AD name the notice really gives: null for a blank or a placeholder (N/A, none, TBD, TBA, pending, "-"). */
export function usableAdName(value) {
  const v = String(value || '').trim();
  if (!v || !/[A-Za-z]{2,}/.test(v) || /^(?:n\/?a|none|tbd|tba|pending|-+)$/i.test(v)) return null;
  return v;
}

/** The fields whose change in a re-sent notice is a correction (the start date is compared as a date). */
const CORRECTION_FIELDS = [
  ['Employee Status', 'Employee status'], ['Position', 'Position'], ['Location', 'Office'], ['Reports To', 'Reports to'],
  ['Department', 'Department'], ['Division', 'Division'], ['Employee #', 'Employee #'],
  // Review round 1: a re-sent notice with another AD name is a correction too.
  ['AD Name', 'AD name'],
];
const sameText = (a, b) => String(a || '').replace(/\s+/g, ' ').trim().toLowerCase() === String(b || '').replace(/\s+/g, ' ').trim().toLowerCase();
const changesText = (changes = []) => changes.map((x) => `${x.label} ${x.from} → ${x.to}`).join('; ');

/**
 * A child ticket's description. A new hire's children open with the notice's
 * fields one per line (name, employee #, position, office, …) so the account
 * can be made without opening the parent; the notice follows, passwords out.
 */
export function childDescription({ key, title, familyKind, c = {}, effectiveDate = null, afterTheFact = false, notice, body = plainBody(notice), steps = null, holdForHr = false }) {
  const intro = holdForHr
    ? `Phase II: please decommission the account of the following user — ${DECOMMISSION_STEP}.`
    : (CHILD_INTRO[key]?.[familyKind] || `${title} for the following ${familyKind === 'onboarding' ? 'new hire' : 'user'}.`);
  let facts;
  // QA 12-16 #1: the notice's "View Employee Record" link (BambooHR), kept as a link.
  const recordUrl = familyKind === 'onboarding' ? employeeRecordUrl(notice?.description) : null;
  const recordLink = recordUrl ? `<a href="${esc(recordUrl)}" target="_blank" rel="noopener noreferrer">Open in BambooHR</a>` : '';
  if (familyKind === 'onboarding') {
    const fields = newHireFields(noticeText(notice));
    const get = (label) => fields.find((f) => f.label === label)?.value || null;
    // QA 12-16 #2: the AD name when the notice carries one (HR may add it to the
    // BambooHR alert), else the name the BGC rule gives, marked as a suggestion.
    const adName = usableAdName(get('AD Name'));
    const expected = adName ? null : expectedAdName(c.person);
    const rows = [
      ['Name', c.person],
      adName ? ['AD name', adName] : null,
      expected ? ['Expected AD name', expected, ' <em style="color:#64748b;">— BGC naming rule, confirm in BambooHR before creating the account</em>'] : null,
      ['Employee #', get('Employee #') || c.employeeId],
      ['Position', get('Position') || c.title],
      ['Employee status', get('Employee Status')],
      ['Department', get('Department')],
      ['Division', get('Division')],
      ['Office', get('Location') || c.office],
      ['Reports to', get('Reports To') || c.manager],
      ['Start date', effectiveDate ? fmtDay(effectiveDate) : null],
    ].filter((row) => row && row[1]);
    const lines = rows.map(([k, v, tail = '']) => `<strong>${esc(k)}:</strong> ${esc(v)}${tail}`);
    if (recordLink) lines.push(`<strong>Employee record:</strong> ${recordLink}`);
    facts = `<p>${lines.join('<br>')}</p>`;
  } else {
    facts = `<p>${esc(c.person || '')}${c.office ? ` — ${esc(c.office)}` : ''}${effectiveDate ? ` — last day ${esc(fmtDay(effectiveDate))}` : ''}${afterTheFact ? ' (after the fact)' : ''}</p>`;
  }
  // QA 12-08 #1: the combined account task lists its steps in order, with their dates.
  const stepList = Array.isArray(steps) && steps.length ? stepListHtml(steps) : '';
  return [
    `<p>${esc(intro)}</p>`,
    facts,
    stepList,
    holdForHr ? `<p><strong>${esc(PHASE2_HOLD_TEXT)}</strong></p>` : '',
    body ? `<p>From the HR notice ${esc(ticketDisplayRef(notice))}:</p><p>${noticeCopyHtml(body, recordUrl)}</p>` : '',
  ].join('');
}

/** The notice's text as HTML; its first "View Employee Record" stays a link when the record's link is known. */
function noticeCopyHtml(body, recordUrl) {
  const html = esc(body).replace(/\n/g, '<br>');
  if (!recordUrl) return html;
  return html.replace(/View Employee Record/i, (text) => `<a href="${esc(recordUrl)}" target="_blank" rel="noopener noreferrer">${text}</a>`);
}

/** The combined task's step list, and the pattern that finds exactly the list as this service wrote it. */
export function stepListHtml(steps) {
  return `<ol>${steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`;
}
const STEP_LIST_RE = /<ol><li>Disable the account — [^<]*<\/li><li>Then decommission it \(Phase II\): [^<]*<\/li><\/ol>/;

/** QA 12-08 #1: why Phase II waits (description, its note and the parent's note). */
export const PHASE2_HOLD_TEXT = 'After-the-fact exit: the account was already disabled outside Ticket Pulse. Do Phase II only when HR confirms the timing (for a dismissal HR says when). It has no due date until then: set one when HR confirms.';

/** QA 12-08 #1: the steps of the combined account task, in order, with their dates when the notice gives the last day. */
export function accountSteps({ disableDue = null, disableOffsetDays = 0, decommissionDue = null, decommissionOffsetDays = 0 } = {}) {
  const when = (v) => {
    const n = Number(v) || 0;
    if (!n) return 'on the last day';
    return `${Math.abs(n)} ${Math.abs(n) === 1 ? 'day' : 'days'} ${n > 0 ? 'after' : 'before'} the last day`;
  };
  const noDate = disableDue || decommissionDue ? '' : ' (the notice gives no last day)';
  return [
    `Disable the account — ${when(disableOffsetDays)}${disableDue ? `, ${fmtDay(disableDue)}` : noDate}.`,
    `Then decommission it (Phase II): ${DECOMMISSION_STEP} — ${when(decommissionOffsetDays)}${decommissionDue ? `, ${fmtDay(decommissionDue)}` : noDate}.`,
  ];
}

/** A short, password-free quote of a notice for notes. */
export function noticeQuote(ticket, max = 400) {
  const body = plainBody(ticket).replace(/\s+/g, ' ');
  const cut = body.length > max ? `${body.slice(0, max)}…` : body;
  return cut;
}

function fmtDay(iso) {
  if (!iso) return 'no date';
  const d = new Date(`${iso}T12:00:00Z`);
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

// ---------------------------------------------------------------- leave notices (QA 11-09 #1)
//
// HR re-sends "On Leave Notification: <person>" when a leave under way
// changes: the body lists the NEW record (leave start, expected return) and
// the REMOVED one. The leave start is then months in the past; IT's work is
// the return. The planner below is pure (no reads, no writes) so the dry-run
// script can replay old notices through it.

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDay = (iso) => { const [, m, d] = String(iso).split('-').map(Number); return `${SHORT_MONTHS[m - 1]} ${d}`; };
// A park holds six months (ticketParkService MAX_PARK_DAYS 184); a later
// return holds as long as allowed and is parked again when it wakes.
const LEAVE_PARK_HOLD_DAYS = 180;
const LEAVE_WAKE_TIME = '08:00:00';
const LEAVE_SUBJECT = /^on leave notification:\s*(.+?)(?:\s+will be going on leave\b.*|\s+expected (?:return|leave) date has changed\b.*)?$/i;

/** `HH:MM:SS` local on `iso` in `timeZone`, as an ISO instant. */
export function localInstant(iso, time, timeZone = 'America/Vancouver') {
  if (!iso) return null;
  let offset = 'Z';
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(new Date(`${iso}T12:00:00Z`));
    const name = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT';
    const m = name.match(/GMT([+-]\d{2}):?(\d{2})?/);
    if (m) offset = `${m[1]}:${m[2] || '00'}`;
  } catch { /* UTC */ }
  return new Date(`${iso}T${time}${offset}`).toISOString();
}

/** "On Leave Notification: Pat Example will be going On Leave" → "pat example" (null when not a leave subject). */
export function leavePersonFromSubject(subject) {
  const m = String(subject || '').replace(/\s+/g, ' ').trim().match(LEAVE_SUBJECT);
  return m ? normalizePersonName(m[1]) || null : null;
}

/**
 * Does this leave notice change a leave IT already holds? A "Removed Leave
 * Records" section with dates, a leave start before the notice with a return
 * date, or a "return date has changed" subject.
 */
export function isLeaveChange(c) {
  if (!c) return false;
  if (c.type === 'leave_change') return c.changed === 'return';
  if (c.type !== 'leave') return false;
  // A leave that has not begun keeps the rule IT works it by: its start.
  if (c.leaveStart && c.noticeDate && c.leaveStart >= c.noticeDate) return false;
  if (c.leaveChange) return true;
  return Boolean(c.leaveStart && c.returnDate && c.noticeDate && c.leaveStart < c.noticeDate);
}

/** The return date a leave notice states (null when it states none). */
export function leaveReturnDate(c) {
  if (!c) return null;
  if (c.type === 'leave_change') return c.changed === 'return' ? c.date || null : null;
  return c.returnDate || null;
}

/** Park a leave ticket until 08:00 on `iso` (workspace time); null when that is not in the future. */
export function leavePark(iso, { timeZone = 'America/Vancouver', now = new Date(), reason, source = 'suggested_hr' } = {}) {
  if (!iso) return null;
  const at = new Date(localInstant(iso, LEAVE_WAKE_TIME, timeZone));
  const nowMs = new Date(now).getTime();
  if (at.getTime() <= nowMs + 3600e3) return null;
  const cap = nowMs + LEAVE_PARK_HOLD_DAYS * 86400e3;
  const capped = at.getTime() > cap;
  return { date: iso, until: (capped ? new Date(cap) : at).toISOString(), capped, reason, source };
}

/**
 * What a leave notice does. Pure: everything it needs comes in.
 *   c          the classification (classifyHrNotice)
 *   side       Settings → leave { assigneeTechId, park }
 *   noticeRef  the notice's display ref ("TP-12" / "#240001")
 *   candidates the person's OPEN leave tickets from before this notice (only
 *              read for a change notice): [{ ticketId, ref, origin, parked,
 *              parkDate, parkSource, dueDate, returnDate }]
 *   today      the local date the rules compare with ("never in the past")
 *   now, timeZone  for the 08:00 park instant
 * Returns a plan { decision, familyKind: 'leave', notice, …, warnings, summary }.
 */
export function planLeaveNotice({ c, side = {}, noticeTicketId = null, noticeRef = 'this notice', candidates = null, today, now = new Date(), timeZone = 'America/Vancouver' }) {
  const person = c?.person || 'this person';
  const what = c?.type === 'leave_change' ? `leave ${c.changed} date change` : 'leave';
  const assigneeTechId = side?.assigneeTechId || null;
  const parkOn = side?.park !== false;
  const assigned = assigneeTechId ? ', assigned per settings' : '';
  const warnings = [];
  const change = isLeaveChange(c);
  const newReturn = leaveReturnDate(c);
  const future = (iso) => Boolean(iso && today && iso > today);
  const returnPark = (reason) => (parkOn && future(newReturn) ? leavePark(newReturn, { timeZone, now, reason }) : null);
  const base = { familyKind: 'leave', leaveChange: change, leaveStart: c?.leaveStart || null, returnDate: newReturn };

  if (!change) {
    // An ordinary notice: due (and parked by the lead time) on the leave start.
    const date = c?.date || null;
    if (date && !future(date) && date !== today) {
      warnings.push(`The notice's date ${date} is already past and it states no later return: no due date, not parked`);
      return {
        ...base, decision: 'notice_is_ticket', warnings,
        notice: { ticketId: noticeTicketId, assigneeTechId, dueDate: null, park: false },
        summary: `${person}: ${what} — the notice is the ticket${assigned}; its date ${fmtDay(date)} is past, so no due date and not parked`,
      };
    }
    return {
      ...base, decision: 'notice_is_ticket', warnings,
      notice: { ticketId: noticeTicketId, assigneeTechId, dueDate: date, park: parkOn },
      summary: `${person}: ${what} — the notice is the ticket${date ? `, due ${fmtDay(date)}` : ''}${assigned}${parkOn && date ? ', parked until its lead time' : ''}`,
    };
  }

  const open = Array.isArray(candidates) ? candidates : [];
  const noticeOnly = (extra = '') => {
    if (!future(newReturn)) {
      warnings.push(newReturn
        ? `The return date ${newReturn} is not in the future: no due date, not parked`
        : `The leave started ${c?.leaveStart ? `on ${c.leaveStart}` : 'before the notice'} and the notice states no return date: no due date, not parked`);
    }
    const park = returnPark(`On leave until ${shortDay(newReturn)} (from the HR notice)`);
    return {
      ...base, decision: 'notice_is_ticket', warnings,
      notice: { ticketId: noticeTicketId, assigneeTechId, dueDate: future(newReturn) ? newReturn : null, park: Boolean(park), returnPark: park },
      summary: future(newReturn)
        ? `${person}: ${what} — the leave is under way; the notice is the ticket, due on the return ${fmtDay(newReturn)}${assigned}${park ? `, parked until ${fmtDay(newReturn)}` : ''}${extra}`
        : `${person}: ${what} — the notice is the ticket${assigned}; no future return date, so no due date and not parked${extra}`,
    };
  };

  if (!open.length) return noticeOnly();
  if (open.length > 1) {
    warnings.push(`${open.length} open leave tickets for ${person} (${open.map((x) => x.ref).join(', ')}): nothing moved`);
    return {
      ...base, decision: 'leave_change_ambiguous', warnings,
      candidates: open.map((x) => ({ ticketId: x.ticketId, ref: x.ref })),
      notice: { ticketId: noticeTicketId, assigneeTechId, dueDate: null, park: false },
      summary: `${person}: leave change — ${open.length} open leave tickets (${open.map((x) => x.ref).join(', ')}); left for a person`,
    };
  }

  const m = open[0];
  const fromReturn = c?.removedReturnDate || m.returnDate || m.parkDate || null;
  const matched = { ticketId: m.ticketId, ref: m.ref, origin: m.origin || null };
  if (!newReturn) {
    warnings.push(`The change notice states no return date: ${m.ref} was not moved`);
    return {
      ...base, decision: 'no_date', warnings, matched, fromReturn,
      candidates: [{ ticketId: m.ticketId, ref: m.ref }],
      notice: { ticketId: noticeTicketId, assigneeTechId, dueDate: null, park: false },
      summary: `${person}: leave change with no return date — ${m.ref} left as it is; left for a person`,
    };
  }
  if (fromReturn && fromReturn === newReturn) {
    return {
      ...base, decision: 'leave_repeat', warnings, matched, fromReturn, toReturn: newReturn,
      notice: { ticketId: noticeTicketId, close: true },
      summary: `${person}: HR sent the leave again with the same return ${fmtDay(newReturn)} — merged into ${m.ref}, nothing moved`,
    };
  }
  const later = !fromReturn || newReturn > fromReturn;
  const repark = future(newReturn)
    ? leavePark(newReturn, { timeZone, now, reason: `On leave until ${shortDay(newReturn)} (HR change notice ${noticeRef})`, source: m.parkSource || 'suggested_hr' })
    : null;
  // The due date follows only when it was the old return (a person's own date stays).
  const moveDue = future(newReturn) && m.dueDate && fromReturn && m.dueDate === fromReturn ? newReturn : null;
  const wake = !repark && Boolean(m.parked);
  const act = repark
    ? `re-parked until ${fmtDay(newReturn)}${repark.capped ? ' (held six months, parked again when it wakes)' : ''}`
    : (wake ? 'woken: the return has come' : 'nothing to park (the return has come)');
  return {
    ...base, decision: later ? 'leave_extended' : 'leave_shortened', warnings, matched, fromReturn, toReturn: newReturn, repark, wake, moveDue,
    notice: { ticketId: noticeTicketId, close: true },
    summary: `${person}: return moved ${fromReturn ? `from ${fmtDay(fromReturn)} ` : ''}to ${fmtDay(newReturn)} — ${m.ref} ${act}; this notice merged into it`,
  };
}

function slugKey(title) {
  return String(title || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'task';
}

// ---------------------------------------------------------------- service

/** An open on/offboarding family with no ticket in it: every child failed when it was organised. */
function isEmptyFamily(f) {
  return f?.status === 'open' && ['onboarding', 'offboarding'].includes(f.kind) && f._count?.members === 0;
}

class HrLifecycleService {
  constructor() {
    this._inFlight = new Set();
  }

  async _ticketService() { return (await import('./ticketService.js')).default; }
  async _linkService() { return (await import('./ticketLinkService.js')).default; }
  async _parkService() { return (await import('./ticketParkService.js')).default; }

  async _timeZone(workspaceId) {
    const ws = await soft(() => prisma.workspace.findUnique({ where: { id: Number(workspaceId) }, select: { defaultTimezone: true } }));
    return ws?.defaultTimezone || 'America/Vancouver';
  }

  async _technicians(workspaceId) {
    return soft(() => prisma.technician.findMany({
      where: { workspaceId: Number(workspaceId), isActive: true },
      // origin: the People picker hides local agents on FreshService tickets (QA 10-09 #1).
      select: { id: true, name: true, email: true, photoUrl: true, origin: true },
      orderBy: { name: 'asc' },
    }), []);
  }

  async _groups(workspaceId) {
    return soft(() => prisma.group.findMany({
      where: { workspaceId: Number(workspaceId), isActive: true },
      select: { id: true, name: true, origin: true },
      orderBy: { name: 'asc' },
    }), []);
  }

  /** The workspace's active categories ({ id, name, parentId }). Never throws. */
  async _categories(workspaceId) {
    return soft(() => prisma.competencyCategory.findMany({
      where: { workspaceId: Number(workspaceId), isActive: true },
      select: { id: true, name: true, parentId: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      take: 1000,
    }), []) || [];
  }

  // ------------------------------------------------------------ settings

  _defaults(techs = [], categories = []) {
    const byName = new Map(techs.map((t) => [normalizePersonName(t.name), t.id]));
    const resolve = (hint) => (hint ? byName.get(normalizePersonName(hint)) ?? null : null);
    const templates = {};
    for (const name of TEMPLATE_NAMES) {
      templates[name] = DEFAULT_TEMPLATES[name].map(({ assigneeHint, ...item }) => {
        const id = resolve(assigneeHint);
        return {
          ...item, assigneeTechId: id, assigneeTechIds: id ? [id] : [], groupId: null,
          ...resolveCategoryHint(CATEGORY_HINTS[templateFamily(name)]?.[item.key], categories),
        };
      });
    }
    const offices = DEFAULT_OFFICE_ROUTING.map(({ hints, ...o }) => ({ ...o, match: [...o.match], assigneeTechIds: hints.map(resolve).filter(Boolean) }));
    return {
      mode: 'off',
      parentAssigneeTechId: resolve(DEFAULT_PARENT_HINT),
      parentDueOffsetDays: DEFAULT_PARENT_DUE_DAYS,
      officeRouting: { offices, fallbackTechIds: [...new Set(offices.flatMap((o) => o.assigneeTechIds))] },
      templates,
      noticeCategories: Object.fromEntries(NOTICE_CATEGORY_GROUPS.map((g) => [g, resolveCategoryHint(NOTICE_CATEGORY_HINTS[g], categories)])),
      leave: { assigneeTechId: null, park: true },
      officeChange: { assigneeTechId: null, park: true },
      wake: { leadDays: DEFAULT_LEAD_DAYS, holidayAware: false, rules: [] },
    };
  }

  /** Does a stored row still lean on a category default (an item or notice group saved before 11-05)? */
  _needsCategoryDefaults(row) {
    const stored = row?.templates && typeof row.templates === 'object' ? row.templates : null;
    if (!stored) return true;
    const notices = stored[NOTICE_CATEGORY_KEY];
    if (!notices || NOTICE_CATEGORY_GROUPS.some((g) => !hasOwn(notices, g))) return true;
    return TEMPLATE_NAMES.some((name) => !Array.isArray(stored[name]) || stored[name].some((i) => !hasOwn(i, 'categoryId') && CATEGORY_HINTS[templateFamily(name)]?.[i.key]));
  }

  _normalize(row, defaults) {
    const templates = {};
    const stored = row?.templates && typeof row.templates === 'object' ? row.templates : {};
    // Saved before the 11-05 due rules: an after-the-fact offset of 0 meant
    // "the notice day at 5 PM" — the overdue-on-arrival bug — and reads as
    // the new default of 5 business days until the settings are saved again.
    const legacyDue = Boolean(row) && !stored[PARENT_KEY];
    for (const name of TEMPLATE_NAMES) {
      const fallback = new Map((defaults.templates[name] || []).map((d) => [d.key, d]));
      templates[name] = Array.isArray(stored[name]) ? stored[name].map((i) => {
        const ids = assigneeIds(i);
        let offset = Number(i.dueOffsetDays) || 0;
        if (legacyDue && name === 'offboarding_after_fact' && offset === 0) offset = DEFAULT_AFTER_FACT_BUSINESS_DAYS;
        const cat = hasOwn(i, 'categoryId') ? catPair(i) : catPair(fallback.get(String(i.key)));
        return {
          key: String(i.key), title: String(i.title), dueOffsetDays: offset,
          assigneeTechId: ids[0] ?? null, assigneeTechIds: ids, groupId: i.groupId ? Number(i.groupId) : null,
          ...cat,
        };
      }) : defaults.templates[name];
    }
    const storedNotices = stored[NOTICE_CATEGORY_KEY] && typeof stored[NOTICE_CATEGORY_KEY] === 'object' ? stored[NOTICE_CATEGORY_KEY] : {};
    const noticeCategories = Object.fromEntries(NOTICE_CATEGORY_GROUPS.map((g) => [g, hasOwn(storedNotices, g) ? catPair(storedNotices[g]) : catPair(defaults.noticeCategories?.[g])]));
    const parentDue = Number(stored[PARENT_KEY]?.dueBusinessDays);
    const parentDueOffsetDays = Number.isInteger(parentDue) && parentDue >= 0 && parentDue <= MAX_PARENT_DUE_DAYS ? parentDue : defaults.parentDueOffsetDays;
    const side = (v, d) => ({
      assigneeTechId: v?.assigneeTechId ? Number(v.assigneeTechId) : (v ? null : d.assigneeTechId),
      park: v ? v.park !== false : d.park,
    });
    return {
      mode: HR_LIFECYCLE_MODES.includes(row?.mode) ? row.mode : defaults.mode,
      parentAssigneeTechId: row ? (row.parentAssigneeTechId ?? null) : defaults.parentAssigneeTechId,
      parentDueOffsetDays,
      officeRouting: normalizeRouting(stored[ROUTING_KEY]) || defaults.officeRouting,
      templates,
      noticeCategories,
      leave: side(row?.leave, defaults.leave),
      officeChange: side(row?.officeChange, defaults.officeChange),
      wake: normalizeWake(stored[WAKE_KEY]) || defaults.wake,
    };
  }

  /** Effective settings (stored row, else the seeded defaults with mode off). */
  async getSettings(workspaceId, { withTechs = true } = {}) {
    const row = await soft(() => prisma.hrLifecycleSettings.findUnique({ where: { workspaceId: Number(workspaceId) } }));
    // Seeding the defaults needs the team; a stored row does not — until it
    // carries the office lists too (rows saved before 8 Oct 2026 do not).
    const seeded = row && row.templates && typeof row.templates === 'object' && row.templates[ROUTING_KEY];
    const techs = seeded || !withTechs ? [] : await this._technicians(workspaceId);
    // Category defaults are names: one read of the taxonomy, only while something still uses a default.
    const categories = this._needsCategoryDefaults(row) ? await this._categories(workspaceId) : [];
    const settings = this._normalize(row, this._defaults(techs, categories));
    return {
      workspaceId: Number(workspaceId),
      ...settings,
      persisted: Boolean(row),
      updatedAt: row?.updatedAt || null,
      updatedBy: row?.updatedBy || null,
    };
  }

  /** The mode alone — the hot path of the creation hook (one PK read). */
  async getMode(workspaceId) {
    const row = await soft(() => prisma.hrLifecycleSettings.findUnique({ where: { workspaceId: Number(workspaceId) }, select: { mode: true } }));
    return HR_LIFECYCLE_MODES.includes(row?.mode) ? row.mode : 'off';
  }

  async _validate(workspaceId, input, current) {
    const techs = await this._technicians(workspaceId);
    const groups = await this._groups(workspaceId);
    const techIds = new Set(techs.map((t) => t.id));
    const groupIds = new Set(groups.map((g) => g.id));
    const techOrNull = (v, where) => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      if (!Number.isInteger(n) || !techIds.has(n)) throw new ValidationError(`${where}: pick an active technician in this workspace`);
      return n;
    };
    const groupOrNull = (v, where) => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      if (!Number.isInteger(n) || !groupIds.has(n)) throw new ValidationError(`${where}: pick a group in this workspace`);
      return n;
    };

    // Categories (QA 11-05 #5): a top-level category of this workspace, and a
    // subcategory under it (or none). Read only when the input carries one.
    let catById = null;
    const categoryPair = async (v, where) => {
      const pair = catPair(v);
      if (!pair.categoryId) {
        if (Number(v?.subcategoryId) > 0) throw new ValidationError(`${where}: pick a category before its subcategory`);
        return { categoryId: null, subcategoryId: null };
      }
      if (!catById) catById = new Map((await this._categories(workspaceId)).map((c) => [c.id, c]));
      const top = catById.get(pair.categoryId);
      if (!top || top.parentId) throw new ValidationError(`${where}: pick a category of this workspace`);
      if (pair.subcategoryId) {
        const sub = catById.get(pair.subcategoryId);
        if (!sub || sub.parentId !== top.id) throw new ValidationError(`${where}: the subcategory must sit under ${top.name}`);
      }
      return pair;
    };

    const next = JSON.parse(JSON.stringify({
      mode: current.mode, parentAssigneeTechId: current.parentAssigneeTechId, templates: current.templates, leave: current.leave, officeChange: current.officeChange,
      officeRouting: current.officeRouting,
      wake: current.wake || { leadDays: DEFAULT_LEAD_DAYS, holidayAware: false, rules: [] },
      parentDueOffsetDays: current.parentDueOffsetDays ?? DEFAULT_PARENT_DUE_DAYS,
      noticeCategories: current.noticeCategories || {},
    }));
    if (input.parentDueOffsetDays !== undefined) {
      const n = Number(input.parentDueOffsetDays);
      if (!Number.isInteger(n) || n < 0 || n > MAX_PARENT_DUE_DAYS) throw new ValidationError(`Parent due: a whole number of business days from 0 to ${MAX_PARENT_DUE_DAYS} after the last day`);
      next.parentDueOffsetDays = n;
    }
    if (input.noticeCategories !== undefined) {
      const v = input.noticeCategories || {};
      if (typeof v !== 'object' || Array.isArray(v)) throw new ValidationError('Notice categories must be an object');
      for (const g of Object.keys(v)) {
        if (!NOTICE_CATEGORY_GROUPS.includes(g)) throw new ValidationError(`Unknown notice kind: ${g}`);
        next.noticeCategories[g] = await categoryPair(v[g], NOTICE_CATEGORY_LABELS[g]);
      }
    }
    if (input.officeRouting !== undefined) {
      const r = input.officeRouting || {};
      if (!Array.isArray(r.offices)) throw new ValidationError('New hires by office: the office list must be a list');
      if (r.offices.length > MAX_OFFICES) throw new ValidationError(`New hires by office: at most ${MAX_OFFICES} offices`);
      const seenKeys = new Set();
      const people = (list, where, max) => {
        const ids = [...new Set((Array.isArray(list) ? list : []).map((v) => techOrNull(v, where)).filter(Boolean))];
        if (ids.length > max) throw new ValidationError(`${where}: at most ${max} people`);
        return ids;
      };
      const offices = r.offices.map((o, i) => {
        const label = String(o?.label || '').replace(/\s+/g, ' ').trim();
        if (!label || label.length > 60) throw new ValidationError(`New hires by office #${i + 1}: a name of 1–60 characters is required`);
        const match = [...new Set((Array.isArray(o?.match) ? o.match : String(o?.match || '').split(',')).map((m) => String(m).replace(/\s+/g, ' ').trim()).filter(Boolean))];
        if (!match.length) throw new ValidationError(`${label}: give at least one office name to match`);
        if (match.length > 12 || match.some((m) => m.length > 40)) throw new ValidationError(`${label}: at most 12 office names of up to 40 characters`);
        let key = /^[a-z0-9_]{1,40}$/.test(String(o?.key || '')) ? String(o.key) : slugKey(label);
        while (seenKeys.has(key)) key = `${key}_2`.slice(0, 40);
        seenKeys.add(key);
        return { key, label, match, assigneeTechIds: people(o?.assigneeTechIds, label, MAX_ASSIGNEES) };
      });
      next.officeRouting = { offices, fallbackTechIds: people(r.fallbackTechIds, 'Any other office', MAX_FALLBACK) };
    }
    if (input.mode !== undefined) {
      if (!HR_LIFECYCLE_MODES.includes(input.mode)) throw new ValidationError(`Mode must be one of: ${HR_LIFECYCLE_MODES.join(', ')}`);
      next.mode = input.mode;
    }
    if (input.parentAssigneeTechId !== undefined) next.parentAssigneeTechId = techOrNull(input.parentAssigneeTechId, 'Parent assignee');
    if (input.templates !== undefined) {
      if (!input.templates || typeof input.templates !== 'object') throw new ValidationError('templates must be an object');
      for (const name of Object.keys(input.templates)) {
        if (!TEMPLATE_NAMES.includes(name)) throw new ValidationError(`Unknown child list: ${name}`);
        const list = input.templates[name];
        if (!Array.isArray(list)) throw new ValidationError(`${TEMPLATE_LABELS[name]}: the child list must be a list`);
        if (list.length > MAX_CHILDREN) throw new ValidationError(`${TEMPLATE_LABELS[name]}: at most ${MAX_CHILDREN} children`);
        const seen = new Set();
        const before = new Map((current.templates?.[name] || []).map((i) => [i.key, i]));
        const cats = [];
        for (const [i, item] of list.entries()) {
          const where = `${TEMPLATE_LABELS[name]} — ${String(item?.title || `#${i + 1}`).trim()}`;
          // An older tab that knows nothing of categories keeps what is saved.
          cats.push(hasOwn(item, 'categoryId') ? await categoryPair(item, where) : catPair(before.get(String(item?.key || ''))));
        }
        next.templates[name] = list.map((item, i) => {
          const title = String(item?.title || '').replace(/\s+/g, ' ').trim();
          if (!title || title.length > 120) throw new ValidationError(`${TEMPLATE_LABELS[name]} #${i + 1}: a title of 1–120 characters is required`);
          let key = String(item?.key || '').trim() || slugKey(title);
          if (!/^[a-z0-9_]{1,40}$/.test(key)) key = slugKey(key);
          if (seen.has(key)) throw new ValidationError(`${TEMPLATE_LABELS[name]}: "${title}" is listed twice`);
          seen.add(key);
          const offset = Number(item?.dueOffsetDays ?? 0);
          if (!Number.isInteger(offset) || offset < -30 || offset > 90) throw new ValidationError(`${TEMPLATE_LABELS[name]} — ${title}: due offset must be a whole number of days between -30 and 90`);
          if (name === 'offboarding_after_fact' && offset < 0) throw new ValidationError(`${TEMPLATE_LABELS[name]} — ${title}: business days after the notice cannot be negative`);
          // Several people may share a child: they take turns (see _pickAssignee).
          // A page that only knows the single field (an older tab) sends a stale list: the single field wins then.
          const listed = Array.isArray(item?.assigneeTechIds) ? item.assigneeTechIds : null;
          const agrees = listed && (item.assigneeTechId === undefined || Number(listed[0] || 0) === Number(item.assigneeTechId || 0));
          const rawIds = agrees ? listed : [item?.assigneeTechId];
          const ids = [...new Set(rawIds.map((v) => techOrNull(v, `${TEMPLATE_LABELS[name]} — ${title}`)).filter(Boolean))];
          if (ids.length > MAX_ASSIGNEES) throw new ValidationError(`${TEMPLATE_LABELS[name]} — ${title}: at most ${MAX_ASSIGNEES} people`);
          return {
            key,
            title,
            dueOffsetDays: offset,
            assigneeTechId: ids[0] ?? null,
            assigneeTechIds: ids,
            groupId: groupOrNull(item?.groupId, `${TEMPLATE_LABELS[name]} — ${title}`),
            ...cats[i],
          };
        });
      }
    }
    if (input.wake !== undefined) {
      const w = input.wake || {};
      const lead = (v, where) => {
        const n = leadOrNull(v);
        if (!n) throw new ValidationError(`${where}: a whole number of days from 1 to ${MAX_LEAD_DAYS}`);
        return n;
      };
      const rules = Array.isArray(w.rules) ? w.rules : [];
      if (rules.length > MAX_WAKE_RULES) throw new ValidationError(`Wake rules: at most ${MAX_WAKE_RULES}`);
      const childKeys = new Set((next.templates.onboarding || []).map((i) => i.key));
      const seenKeys = new Set();
      next.wake = {
        leadDays: w.leadDays !== undefined ? lead(w.leadDays, 'Onboarding wakes') : next.wake.leadDays,
        holidayAware: w.holidayAware !== undefined ? w.holidayAware === true : next.wake.holidayAware,
        rules: rules.map((r, i) => {
          const titleMatch = [...new Set((Array.isArray(r?.titleMatch) ? r.titleMatch : String(r?.titleMatch || '').split(',')).map((m) => String(m).replace(/\s+/g, ' ').trim()).filter(Boolean))];
          if (titleMatch.length > 12 || titleMatch.some((m) => m.length > 40)) throw new ValidationError(`Wake rule #${i + 1}: at most 12 job-title words of up to 40 characters`);
          const items = [...new Set((Array.isArray(r?.items) ? r.items : []).map(String))];
          const unknown = items.find((k) => !childKeys.has(k));
          if (unknown) throw new ValidationError(`Wake rule #${i + 1}: "${unknown}" is not an onboarding child`);
          if (!titleMatch.length && !items.length) throw new ValidationError(`Wake rule #${i + 1}: give a job title or pick a child (the lead for everyone is set above)`);
          let key = /^[a-z0-9_]{1,40}$/.test(String(r?.key || '')) ? String(r.key) : slugKey(`${titleMatch.join('_') || 'all'}_${items.join('_') || 'family'}`);
          while (seenKeys.has(key)) key = `${key}_2`.slice(0, 40);
          seenKeys.add(key);
          return { key, titleMatch, items, leadDays: lead(r?.leadDays, `Wake rule #${i + 1}`) };
        }),
      };
    }
    for (const side of ['leave', 'officeChange']) {
      if (input[side] === undefined) continue;
      const v = input[side] || {};
      next[side] = {
        assigneeTechId: v.assigneeTechId !== undefined ? techOrNull(v.assigneeTechId, side === 'leave' ? 'Leave assignee' : 'Office change assignee') : next[side].assigneeTechId,
        park: v.park !== undefined ? v.park !== false : next[side].park,
      };
    }
    return next;
  }

  /** Field-level diff for the audit (path, before, after). */
  diffSettings(before, after) {
    const changes = [];
    const push = (field, a, b) => {
      if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) changes.push({ field, before: a ?? null, after: b ?? null });
    };
    push('mode', before.mode, after.mode);
    push('parentAssigneeTechId', before.parentAssigneeTechId, after.parentAssigneeTechId);
    push('parentDueOffsetDays', before.parentDueOffsetDays, after.parentDueOffsetDays);
    for (const g of NOTICE_CATEGORY_GROUPS) {
      push(`noticeCategories.${g}`, catPair(before.noticeCategories?.[g]), catPair(after.noticeCategories?.[g]));
    }
    for (const side of ['leave', 'officeChange']) {
      push(`${side}.assigneeTechId`, before[side]?.assigneeTechId, after[side]?.assigneeTechId);
      push(`${side}.park`, before[side]?.park, after[side]?.park);
    }
    const ra = before.officeRouting || { offices: [], fallbackTechIds: [] };
    const rb = after.officeRouting || { offices: [], fallbackTechIds: [] };
    const raBy = new Map(ra.offices.map((o) => [o.key, o]));
    const rbBy = new Map(rb.offices.map((o) => [o.key, o]));
    for (const o of ra.offices) if (!rbBy.has(o.key)) changes.push({ field: `officeRouting[${o.key}]`, before: o, after: null });
    for (const o of rb.offices) {
      const prev = raBy.get(o.key);
      if (!prev) { changes.push({ field: `officeRouting[${o.key}]`, before: null, after: o }); continue; }
      for (const f of ['label', 'match', 'assigneeTechIds']) push(`officeRouting[${o.key}].${f}`, prev[f], o[f]);
    }
    push('officeRouting.fallbackTechIds', ra.fallbackTechIds, rb.fallbackTechIds);
    push('wake.leadDays', before.wake?.leadDays, after.wake?.leadDays);
    push('wake.holidayAware', before.wake?.holidayAware, after.wake?.holidayAware);
    push('wake.rules', before.wake?.rules || [], after.wake?.rules || []);
    for (const name of TEMPLATE_NAMES) {
      const a = before.templates?.[name] || [];
      const b = after.templates?.[name] || [];
      const aBy = new Map(a.map((i) => [i.key, i]));
      const bBy = new Map(b.map((i) => [i.key, i]));
      for (const item of a) if (!bBy.has(item.key)) changes.push({ field: `templates.${name}[${item.key}]`, before: item, after: null });
      for (const item of b) {
        const prev = aBy.get(item.key);
        if (!prev) { changes.push({ field: `templates.${name}[${item.key}]`, before: null, after: item }); continue; }
        for (const f of ['title', 'dueOffsetDays']) push(`templates.${name}[${item.key}].${f}`, prev[f], item[f]);
        const was = assigneeIds(prev);
        const now = assigneeIds(item);
        if (was.length > 1 || now.length > 1) push(`templates.${name}[${item.key}].assigneeTechIds`, was, now);
        else push(`templates.${name}[${item.key}].assigneeTechId`, was[0], now[0]);
        push(`templates.${name}[${item.key}].groupId`, prev.groupId, item.groupId);
        push(`templates.${name}[${item.key}].category`, catPair(prev), catPair(item));
      }
      const order = (list) => list.map((i) => i.key).filter((k) => aBy.has(k) && bBy.has(k));
      if (JSON.stringify(order(a)) !== JSON.stringify(order(b))) push(`templates.${name}.order`, order(a), order(b));
    }
    return changes;
  }

  /** Save settings; every changed field is audited (who / when / before → after). */
  async updateSettings(workspaceId, input = {}, actor = null) {
    const ws = Number(workspaceId);
    const current = await this.getSettings(ws);
    const next = await this._validate(ws, input || {}, current);
    const changes = this.diffSettings(current, next);
    if (!changes.length && current.persisted) return { settings: current, changes: [] };
    const who = actor?.email || actor?.name || null;
    const data = {
      mode: next.mode,
      parentAssigneeTechId: next.parentAssigneeTechId,
      templates: {
        ...next.templates,
        [ROUTING_KEY]: next.officeRouting,
        [WAKE_KEY]: next.wake,
        [PARENT_KEY]: { dueBusinessDays: next.parentDueOffsetDays ?? DEFAULT_PARENT_DUE_DAYS },
        [NOTICE_CATEGORY_KEY]: Object.fromEntries(NOTICE_CATEGORY_GROUPS.map((g) => [g, catPair(next.noticeCategories?.[g])])),
      },
      leave: next.leave,
      officeChange: next.officeChange,
      updatedBy: who,
    };
    await prisma.$transaction([
      prisma.hrLifecycleSettings.upsert({ where: { workspaceId: ws }, create: { workspaceId: ws, ...data }, update: data }),
      ...(changes.length ? [prisma.hrLifecycleSettingsChange.createMany({
        data: changes.map((c) => ({
          workspaceId: ws, changedBy: actor?.email || null, changedByName: actor?.name || null, field: c.field, before: c.before, after: c.after,
        })),
      })] : []),
    ]);
    logger.info(`HR lifecycle settings ws ${ws} changed by ${who || 'unknown'}: ${changes.map((c) => c.field).join(', ') || 'first save'}`);
    return { settings: await this.getSettings(ws), changes };
  }

  async listSettingsChanges(workspaceId, { limit = 100 } = {}) {
    return soft(() => prisma.hrLifecycleSettingsChange.findMany({
      where: { workspaceId: Number(workspaceId) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: Math.min(Math.max(Number(limit) || 100, 1), 500),
    }), []);
  }

  detectionRules() {
    return {
      senders: [...HR_SENDERS],
      rules: DETECTION_RULES.map(({ type, label, sender, subject, example, action }) => ({ type, label, sender, pattern: subject, example, action })),
      afterTheFact: 'A departure is after the fact when the notice arrives on or after the last day (workspace time), or says "effective immediately"; a notice with no last day counts as planned. Planned: one account task covers disabling the account and then decommissioning it (Phase II). After the fact the account is already disabled outside Ticket Pulse, so only Phase II is created, with no due date: it waits for HR to confirm the timing.',
      matching: 'A person is matched by their BambooHR employee id first, then by their normalised name.',
      recency: `Only tickets created in the last ${RECENT_DAYS} days are handled (history backfills never start a family).`,
      passwords: 'Lines that carry a password are removed from anything written into child descriptions or notes.',
      sharing: 'A child with several people goes to one of them: they take turns, and anyone off that day is skipped.',
      parking: 'Children sleep with no owner until the lead time before the date (new hire: 21 days unless Settings → When onboarding wakes says otherwise, per job title and child; departure: 14 days). When they wake, the owner is chosen from who is here that day: the people of the ticket, the office team, or AI routing. A date change from HR moves the due dates and the parks together; on a departure each ticket keeps its owner, unless the owner is away on the new date (or the ticket\'s new due date) or the new date is more than two weeks away. A cancellation closes the family.',
      offices: 'A new hire\'s children with no default assignee go to one person from the list of the hire\'s office (both to the same person, in turn); an office with no list uses "Any other office"; no list at all means AI routing.',
    };
  }

  // ------------------------------------------------------------ tickets

  async _loadTicket(ticketId, workspaceId) {
    return soft(() => prisma.ticket.findFirst({
      where: { id: Number(ticketId), workspaceId: Number(workspaceId) },
      select: {
        id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true,
        description: true, descriptionText: true, status: true, priority: true, dueBy: true, createdAt: true,
        assignedTechId: true, requesterId: true, parkedUntil: true,
        requester: { select: { email: true, name: true } },
      },
    }));
  }

  async _isTerminal(workspaceId, status) {
    if (['Deleted', 'Spam'].includes(status)) return true;
    const base = await Promise.resolve().then(() => statusService.baseStatusOf(workspaceId, status)).catch(() => null);
    return TERMINAL_BASE_STATUSES.includes(base || status);
  }

  _isNative(t) { return t?.origin === 'ticketpulse'; }

  /** The business calendar an offboarding's due dates walk (null = Monday to Friday; onboarding needs none). */
  async _calendarFor(workspaceId, kind) {
    return kind === 'offboarding' ? businessCalendarService.loadCalendarSafe(Number(workspaceId)) : null;
  }

  /** The day HR's notice reached IT (stored since 11-05; older families: the day the family was made). */
  _noticeDateOf(family, tz) {
    return family?.details?.noticeDate || (family?.createdAt ? localDate(family.createdAt, tz) : null);
  }

  /** Due date of one member of an existing family when its date moves or it wakes (familyDueDate). */
  _memberDue(family, { role, offsetDays = 0, date, settings, calendar, tz, floor = null }) {
    return familyDueDate({
      kind: family.kind, afterTheFact: family.afterTheFact === true, role, offsetDays, date,
      noticeDate: family.kind === 'offboarding' ? this._noticeDateOf(family, tz) : null,
      parentDueOffsetDays: settings?.parentDueOffsetDays ?? DEFAULT_PARENT_DUE_DAYS, calendar,
      floor: family.kind === 'offboarding' ? floor : null,
    });
  }

  /** A child's category from its template (settings), else the built-in default for that key. */
  _categoryForKey(settings, familyKind, key, template = null) {
    const names = template ? [template] : (familyKind === 'onboarding' ? ['onboarding'] : ['offboarding_standard', 'offboarding_after_fact']);
    // QA 12-08 #1: the combined account task is filed like Disable Account.
    const lookup = key === ACCOUNT_KEY ? 'disable_account' : key;
    for (const name of names) {
      const item = (settings?.templates?.[name] || []).find((i) => i.key === lookup);
      if (item && hasOwn(item, 'categoryId')) return catPair(item);
    }
    return { categoryId: null, subcategoryId: null };
  }

  /** The category a notice of this type gets (Settings → notice categories), or nulls. */
  _noticeCategory(settings, type) {
    const group = NOTICE_TYPE_GROUP[type];
    return group ? catPair(settings?.noticeCategories?.[group]) : { categoryId: null, subcategoryId: null };
  }

  /**
   * QA 11-05b #2 (product decision): the master ticket of a family — the HR notice that
   * holds the children — is filed under its FAMILY: Onboarding & Offboarding >
   * Offboarding for an offboarding, > Onboarding for an onboarding (the
   * "Departure notices" / "New-hire notices" rows of Settings → Notice
   * categories). It follows the family kind, never the notice's own type
   * reading, so a parent can never land under another group's category.
   */
  _familyCategory(settings, familyKind) {
    return this._noticeCategory(settings, familyKind === 'onboarding' ? 'new_hire' : 'departure');
  }

  /**
   * Did a PERSON set this ticket's category? Their edit leaves a history row
   * (fields_updated / fs_write_back) that changes the category, by a human
   * (actorKind 'human', or an older row whose actor is not Ticket Pulse / the
   * AI / FreshService). Reads only. On a failed read: true, so nothing a
   * person may have chosen is overwritten.
   */
  async _categorySetByPerson(ticketId) {
    try {
      const rows = await prisma.ticketActivity.findMany({
        where: { ticketId: Number(ticketId), activityType: { in: ['fields_updated', 'fs_write_back'] } },
        select: { performedBy: true, details: true },
        orderBy: { id: 'desc' },
        take: 200,
      });
      return (rows || []).some((r) => {
        const d = r.details && typeof r.details === 'object' ? r.details : {};
        const ch = d.changes && typeof d.changes === 'object' ? d.changes : {};
        // TP-born edits record internalCategoryId / internalSubcategoryId; the FS-born write-back records `category`.
        if (!['internalCategoryId', 'internalSubcategoryId', 'category'].some((k) => hasOwn(ch, k))) return false;
        // personal_key (4.4.05) = a person acting through their own API key.
        if (d.actorKind && !['human', 'personal_key'].includes(d.actorKind)) return false;
        // "Ticket Pulse (Onboarding)" (role automation) is stamped 'human' by actorKindOf: the name decides.
        return !/^(ticket pulse|freshservice|ai\b|system|notification workflow|ticket workflow)/i.test(String(r.performedBy || '').trim());
      });
    } catch (err) {
      logger.debug?.(`HR lifecycle: category history not read for ticket ${ticketId}: ${err.message}`);
      return true;
    }
  }

  /**
   * QA 11-05 #5: give an uncategorized family ticket its template category,
   * as a system change in its history (no workflow event). Never overwrites
   * a category somebody — or the AI — already set. The AI run that may
   * follow keeps it (fit 'template', see assignmentPipelineService).
   *
   * Live (default): TP-born through updateTicketFields with no fields_updated
   * event, then the one ticket.categorized the AI would have fired (workflows
   * may wait for the category, QA 09-23 #1); FS-born through the FS
   * write-back, like the notice's owner and due date.
   * backfill: no event at all; FS-born tickets get the Ticket Pulse category
   * on our row only (no FreshService write), with the same history row.
   * `replace` (QA 11-05b #2, a family's master ticket only): a category the
   * AI or the sync set is replaced by the family's; one a PERSON set
   * (_categorySetByPerson) is still never touched.
   * Returns true when it wrote. Never throws.
   */
  async _applyCategory(t, pair, out, { recheck = true, backfill = false, replace = false } = {}) {
    const { categoryId, subcategoryId } = catPair(pair);
    if (!t || !categoryId) return false;
    try {
      const row = recheck
        ? await soft(() => prisma.ticket.findFirst({ where: { id: t.id, workspaceId: t.workspaceId }, select: { internalCategoryId: true, internalSubcategoryId: true } }))
        : { internalCategoryId: t.internalCategoryId ?? null, internalSubcategoryId: t.internalSubcategoryId ?? null };
      let from = null;
      if (row?.internalCategoryId) {
        if (!replace) return false;
        const same = Number(row.internalCategoryId) === categoryId && (Number(row.internalSubcategoryId) || null) === (subcategoryId || null);
        if (same) {
          await this._markTemplateCategory(t.id);
          return false;
        }
        if (await this._categorySetByPerson(t.id)) return false;
        from = { categoryId: Number(row.internalCategoryId), subcategoryId: Number(row.internalSubcategoryId) || null };
      }
      const svc = await this._ticketService();
      const input = { internalCategoryId: categoryId, internalSubcategoryId: subcategoryId };
      if (this._isNative(t)) {
        await svc.updateTicketFields(t.id, t.workspaceId, input, HR_LIFECYCLE_ACTOR, { emitEvent: false });
      } else if (backfill) {
        await this._writeCategoryLocally(t, input, from);
      } else {
        await svc.updateFsTicket(t.id, t.workspaceId, input, HR_LIFECYCLE_ACTOR, { notifyLifecycle: false, auditDetails: { reason: TEMPLATE_CATEGORY_NOTE } });
      }
      await this._markTemplateCategory(t.id);
      t.internalCategoryId = categoryId;
      if (!backfill && this._isNative(t)) {
        import('./ticketLifecycleNotificationService.js')
          .then(({ emitTicketEvent }) => emitTicketEvent?.('ticket.categorized', t.id, {
            source: 'hr_lifecycle',
            dedupeStamp: `categorized:${t.id}:${categoryId}:${subcategoryId || 0}`,
            extra: { first: !from, fromCategoryId: from?.categoryId ?? null, toCategoryId: categoryId, toSubcategoryId: subcategoryId || null, fit: TEMPLATE_CATEGORY_FIT, by: 'automation' },
          }))
          .catch(() => {});
      }
      return true;
    } catch (err) {
      out?.warnings?.push(`Category on ${ticketDisplayRef(t)} not set: ${err.message}`);
      return false;
    }
  }

  /** FS-born, backfill only: the Ticket Pulse category on our row and a history row; FreshService is not written. */
  async _writeCategoryLocally(t, { internalCategoryId, internalSubcategoryId }, from = null) {
    const names = await soft(() => prisma.competencyCategory.findMany({
      where: { id: { in: [internalCategoryId, internalSubcategoryId].filter(Boolean) } }, select: { id: true, name: true },
    }), []) || [];
    const name = (id) => names.find((n) => n.id === id)?.name || null;
    await prisma.ticket.update({
      where: { id: t.id },
      data: {
        internalCategoryId, internalSubcategoryId: internalSubcategoryId || null,
        tpSkill: name(internalCategoryId), tpSubskill: internalSubcategoryId ? name(internalSubcategoryId) : null,
      },
    });
    const { default: activityRepo } = await import('./ticketActivityRepository.js');
    await activityRepo.create({
      ticketId: t.id,
      activityType: 'fields_updated',
      performedBy: HR_LIFECYCLE_ACTOR.name,
      performedAt: new Date(),
      details: {
        source: 'hr_lifecycle_backfill', actorKind: 'system', reason: TEMPLATE_CATEGORY_NOTE,
        changes: {
          internalCategoryId: { from: from?.categoryId ?? null, to: internalCategoryId },
          ...(internalSubcategoryId || from?.subcategoryId ? { internalSubcategoryId: { from: from?.subcategoryId ?? null, to: internalSubcategoryId || null } } : {}),
        },
      },
    }).catch(() => {});
  }

  /** Mark a category as the template's, so the AI classification keeps it. */
  async _markTemplateCategory(ticketId) {
    return soft(() => prisma.ticket.update({
      where: { id: Number(ticketId) },
      data: { internalCategoryFit: TEMPLATE_CATEGORY_FIT, internalCategoryRationale: TEMPLATE_CATEGORY_NOTE },
    }));
  }

  async _assign(t, techId, out) {
    if (!techId || Number(t.assignedTechId) === Number(techId)) return;
    try {
      const svc = await this._ticketService();
      if (this._isNative(t)) await svc.assignTicket(t.id, t.workspaceId, techId, HR_LIFECYCLE_ACTOR, { familyOwnerBypass: true });
      else await svc.updateFsTicket(t.id, t.workspaceId, { assignedTechId: techId }, HR_LIFECYCLE_ACTOR, { familyOwnerBypass: true });
      t.assignedTechId = techId;
    } catch (err) {
      out.warnings.push(`Assigning ${ticketDisplayRef(t)} failed: ${err.message}`);
    }
  }

  async _setDue(t, iso, tz, out) {
    if (!iso) return;
    const due = dueInstant(iso, tz);
    if (t.dueBy && Math.abs(new Date(t.dueBy).getTime() - new Date(due).getTime()) < 60e3) return;
    try {
      const svc = await this._ticketService();
      if (this._isNative(t)) await svc.updateTicketFields(t.id, t.workspaceId, { dueBy: due }, HR_LIFECYCLE_ACTOR);
      else await svc.updateFsTicket(t.id, t.workspaceId, { dueBy: due }, HR_LIFECYCLE_ACTOR);
      t.dueBy = due;
    } catch (err) {
      out.warnings.push(`Due date on ${ticketDisplayRef(t)} not set: ${err.message}`);
    }
  }

  async _close(t, out, { resolutionReason = null, resolutionNote = null } = {}) {
    try {
      const svc = await this._ticketService();
      // A resolution note rides on TP-born tickets (FreshService-born ones get the private note).
      if (this._isNative(t)) await svc.changeStatus(t.id, t.workspaceId, 'Closed', HR_LIFECYCLE_ACTOR, ...(resolutionReason ? [{ resolutionReason, resolutionNote }] : []));
      else await svc.updateFsTicket(t.id, t.workspaceId, { status: 'Closed' }, HR_LIFECYCLE_ACTOR);
      t.status = 'Closed';
      return true;
    } catch (err) {
      out.warnings.push(`Closing ${ticketDisplayRef(t)} failed: ${err.message}`);
      return false;
    }
  }

  async _note(t, html, out) {
    try {
      const svc = await this._ticketService();
      await svc.addPrivateNote(t.id, t.workspaceId, { bodyHtml: html }, HR_LIFECYCLE_ACTOR);
    } catch (err) {
      out.warnings.push(`Note on ${ticketDisplayRef(t)} failed: ${err.message}`);
    }
  }

  async _link(parent, related, out) {
    try {
      const links = await this._linkService();
      await links.link(parent.id, parent.workspaceId, { relatedTicketId: related.id, kind: 'related_to' }, HR_LIFECYCLE_ACTOR);
    } catch (err) {
      out.warnings.push(`Linking ${ticketDisplayRef(related)} to ${ticketDisplayRef(parent)} failed: ${err.message}`);
    }
  }

  /**
   * Keep one family ticket asleep until the work is due to start: the lead
   * time before the family date (new hire 14 days, departure the Monday of
   * that week — hrWakeDate). A parked ticket follows the date; one that is
   * awake is parked when `whenAwake` allows it ('always', or 'far' = only
   * when the wake is two weeks or more away). When the lead time has already
   * begun a parked ticket is woken. Returns 'parked' | 'moved' | 'woken' | null.
   */
  async _parkUntilNeeded(t, familyKind, dateIso, out, { whenAwake = 'always', release = false, hint = null } = {}) {
    if (!dateIso || !t) return null;
    try {
      const parks = await this._parkService();
      const wakeOpts = await this._wakeOptions(t.workspaceId, familyKind, t.id, hint);
      const s = await parks.hrWakeFor(t.workspaceId, familyKind === 'onboarding' ? 'new_hire' : 'departure', dateIso, wakeOpts);
      if (!s) return null;
      const parked = Boolean(t.parkedUntil);
      if (s.started || !s.holdUntil) {
        if (parked) {
          await parks.unpark(t.id, t.workspaceId, { reason: 'unparked', reopen: true, note: `The date moved to ${fmtDay(dateIso)}: the work is due to start` }, PARK_ACTOR);
          t.parkedUntil = null;
          return 'woken';
        }
        return null;
      }
      const same = parked && Math.abs(new Date(t.parkedUntil).getTime() - new Date(s.holdUntil).getTime()) < 5 * 86400e3 && (s.usable ? Math.abs(new Date(t.parkedUntil).getTime() - new Date(s.until).getTime()) < 60e3 : true);
      const skipAwake = !parked && (whenAwake === 'never' || (whenAwake === 'far' && new Date(s.holdUntil).getTime() < Date.now() + 14 * 86400e3));
      if (skipAwake) return null;
      let result = null;
      if (!same) {
        const reason = familyKind === 'onboarding'
          ? `Starts ${fmtDay(dateIso)} — onboarding (from the HR notice)`
          : `Last day ${fmtDay(dateIso)} — offboarding (from the HR notice)`;
        await parks.park(t.id, t.workspaceId, { kind: 'until_date', until: s.holdUntil, reason }, PARK_ACTOR, { source: 'suggested_hr' });
        t.parkedUntil = new Date(s.holdUntil);
        result = parked ? 'moved' : 'parked';
      }
      t.wakeDate = s.wakeDate;
      // Asleep = nobody's yet: the owner is chosen when it wakes (who is here THEN).
      if (release && t.assignedTechId && this._isNative(t)) {
        const svc = await this._ticketService();
        await svc.assignTicket(t.id, t.workspaceId, null, HR_LIFECYCLE_ACTOR, { familyOwnerBypass: true });
        t.assignedTechId = null;
        result = result || 'released';
      }
      return result;
    } catch (err) {
      out?.warnings?.push(`Park of ${ticketDisplayRef(t)} skipped: ${err.message}`);
      return null;
    }
  }

  /**
   * QA 10-22 #6/#7: the onboarding lead for one ticket (its child key and the
   * hire's job title, looked up when the caller does not know them) and the
   * holiday option. Offboarding keeps its fixed lead.
   */
  async _wakeOptions(workspaceId, familyKind, ticketId, hint = null) {
    if (familyKind !== 'onboarding') return {};
    const settings = await soft(() => this.getSettings(workspaceId, { withTechs: false }));
    const wake = settings?.wake;
    if (!wake) return {};
    let templateKey = hint?.templateKey ?? null;
    let title = hint?.title ?? null;
    if (!hint && ticketId) {
      const member = await soft(() => prisma.hrLifecycleFamilyMember.findFirst({ where: { ticketId: Number(ticketId), workspaceId: Number(workspaceId) }, orderBy: { id: 'desc' }, select: { familyId: true, role: true, templateKey: true } }));
      if (member?.role === 'child') templateKey = member.templateKey || null;
      const family = await soft(() => prisma.hrLifecycleFamily.findFirst({
        where: member ? { id: member.familyId } : { parentTicketId: Number(ticketId), workspaceId: Number(workspaceId) },
        select: { details: true },
      }));
      title = family?.details?.title || null;
    }
    return { leadDays: onboardingLeadDays(wake, { title, templateKey }), holidayAware: wake.holidayAware === true };
  }

  // ------------------------------------------------------------ families

  /**
   * Who gets this child. One person: that person. Several: they take turns
   * (whoever was given this kind of child longest ago), skipping anyone who
   * is off today while somebody else is in. Reads only.
   */
  async _pickAssignee(workspaceId, item, tz) {
    return this._takeTurn(workspaceId, await this._activeIds(workspaceId, assigneeIds(item)), tz, { keys: [item.key] });
  }

  /**
   * 13 Nov 2026: the people on a list who can still be given a ticket. Andrew
   * Fong was the whole Toronto list when he left; the next Toronto hire's two
   * children were refused ("Technician not found") and never created. Someone
   * deactivated is skipped here, so the list falls through to the next choice.
   * A failed read keeps the list as it is.
   */
  async _activeIds(workspaceId, ids) {
    const list = (ids || []).map(Number).filter(Boolean);
    if (!list.length) return list;
    const rows = await soft(() => prisma.technician.findMany({
      where: { workspaceId: Number(workspaceId), id: { in: list } }, select: { id: true, isActive: true },
    }), null);
    if (!Array.isArray(rows)) return list;
    const gone = new Set(rows.filter((r) => r.isActive === false).map((r) => Number(r.id)));
    return list.filter((id) => !gone.has(id));
  }

  /** The office list a notice's office falls under (first match in list order), or null. */
  _officeRule(settings, office) {
    const o = String(office || '').toLowerCase();
    if (!o) return null;
    return (settings.officeRouting?.offices || []).find((r) => r.match.some((m) => o.includes(String(m).toLowerCase()))) || null;
  }

  /**
   * Who looks after a new hire of this office: somebody on the office's list
   * (or on "Any other office"), in turn. `prefer` keeps a person who already
   * holds one of the hire's tickets. Returns { techId, label, ids }.
   */
  async _pickForOffice(workspaceId, settings, office, tz, { prefer = [], balance = false } = {}) {
    const rule = this._officeRule(settings, office);
    const others = await this._activeIds(workspaceId, settings.officeRouting?.fallbackTechIds || []);
    let ids = rule ? await this._activeIds(workspaceId, rule.assigneeTechIds) : others;
    let label = rule ? rule.label : 'Any other office';
    // Nobody on the office's list is with us any more: anyone else, and say so.
    if (rule && !ids.length && rule.assigneeTechIds.length && others.length) {
      ids = others;
      label = `${rule.label} — nobody on its list is active, anyone else`;
    }
    if (!ids.length) return { techId: null, label, ids };
    const kept = prefer.map(Number).find((id) => ids.includes(id));
    if (kept) return { techId: kept, label, ids };
    // The office team first; when every one of them is off today, anyone else.
    if (rule && others.length) {
      const away = await this._awayToday(ids, tz);
      if (ids.every((id) => away.has(id))) {
        const rest = others.filter((id) => !ids.includes(id));
        if (rest.length) { ids = rest; label = `${rule.label} — everyone off, anyone else`; }
      }
    }
    if (balance) return { techId: await this._leastLoaded(workspaceId, ids, tz), label, ids };
    const keys = (settings.templates?.onboarding || []).map((i) => i.key);
    return { techId: await this._takeTurn(workspaceId, ids, tz, { keys, kind: 'onboarding' }), label, ids };
  }

  /** Who of these people has a full-day OFF leave today. */
  async _awayToday(ids, tz) {
    if (!ids.length) return new Set();
    const today = new Date(`${localDate(new Date(), tz || 'America/Vancouver')}T00:00:00Z`);
    const off = await soft(() => prisma.technicianLeave.findMany({
      where: { technicianId: { in: ids }, leaveDate: today, status: 'APPROVED', category: 'OFF' },
      select: { technicianId: true, isFullDay: true },
      take: 50,
    }), []);
    return new Set((off || []).filter((l) => l.isFullDay !== false).map((l) => l.technicianId));
  }

  /**
   * The person holding the fewest open new-hire children right now (list
   * order breaks a tie), skipping anyone off today. Used when tickets are
   * handed out again: "whose turn" by creation order would pile them up.
   */
  async _leastLoaded(workspaceId, ids, tz, { kind = 'onboarding', keys = null } = {}) {
    if (ids.length <= 1) return ids[0] ?? null;
    const ws = Number(workspaceId);
    const away = await this._awayToday(ids, tz);
    const pool = ids.filter((id) => !away.has(id));
    const candidates = pool.length ? pool : ids;
    const members = await soft(() => prisma.hrLifecycleFamilyMember.findMany({
      where: { workspaceId: ws, role: 'child', ...(keys ? { templateKey: { in: keys } } : {}), family: { kind, status: 'open' } }, select: { ticketId: true }, take: 400, orderBy: { id: 'desc' },
    }), []) || [];
    const tickets = members.length ? await soft(() => prisma.ticket.findMany({
      where: { id: { in: members.map((m) => m.ticketId) }, workspaceId: ws, assignedTechId: { in: candidates } }, select: { id: true, assignedTechId: true, status: true },
    }), []) || [] : [];
    const load = new Map(candidates.map((id) => [id, 0]));
    for (const t of tickets) {
      if (!load.has(Number(t.assignedTechId)) || await this._isTerminal(ws, t.status)) continue;
      load.set(Number(t.assignedTechId), load.get(Number(t.assignedTechId)) + 1);
    }
    // Equal load: whoever was given a family ticket longest ago (never = first).
    const recent = await soft(() => prisma.hrLifecycleEvent.findMany({
      where: { workspaceId: ws, decision: { in: ['assign_due', 'reroute_office'] } }, orderBy: { id: 'desc' }, take: 60, select: { id: true, details: true },
    }), []) || [];
    const newest = [...recent].sort((x, y) => y.id - x.id);
    const lastTurn = (id) => { const i = newest.findIndex((e) => Number(e.details?.techId) === id); return i === -1 ? 1e9 : i; };
    return [...candidates].sort((a, b) => load.get(a) - load.get(b) || lastTurn(b) - lastTurn(a) || ids.indexOf(a) - ids.indexOf(b))[0];
  }

  async _takeTurn(workspaceId, ids, tz, { keys = [], kind = null } = {}) {
    if (ids.length <= 1) return ids[0] ?? null;
    const ws = Number(workspaceId);
    const away = await this._awayToday(ids, tz);
    const pool = ids.filter((id) => !away.has(id));
    const candidates = pool.length ? pool : ids;
    const recent = await soft(() => prisma.hrLifecycleFamilyMember.findMany({
      where: { workspaceId: ws, role: 'child', templateKey: { in: keys }, ...(kind ? { family: { kind } } : {}) }, orderBy: { id: 'desc' }, take: 40, select: { id: true, ticketId: true },
    }), []) || [];
    const newestFirst = [...recent].sort((a, b) => b.id - a.id);
    const tickets = newestFirst.length ? await soft(() => prisma.ticket.findMany({
      where: { id: { in: newestFirst.map((r) => r.ticketId) }, workspaceId: ws }, select: { id: true, assignedTechId: true },
    }), []) || [] : [];
    const owner = new Map(tickets.map((t) => [t.id, t.assignedTechId]));
    const lastTurn = (id) => {
      const i = newestFirst.findIndex((r) => Number(owner.get(r.ticketId)) === id);
      return i === -1 ? 1e9 : i;
    };
    return [...candidates].sort((a, b) => lastTurn(b) - lastTurn(a) || ids.indexOf(a) - ids.indexOf(b))[0];
  }

  /** NH automation tickets of the last months (one read, shared by a candidates run). */
  async _nhTickets(workspaceId) {
    return await soft(() => prisma.ticket.findMany({
      where: { workspaceId: Number(workspaceId), subject: { startsWith: 'NH ' }, createdAt: { gte: new Date(Date.now() - ADOPT_LOOKBACK_DAYS * 86400e3) } },
      select: {
        id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true, description: true,
        descriptionText: true, status: true, createdAt: true, assignedTechId: true, requester: { select: { email: true } },
      },
      take: 300,
      orderBy: { id: 'desc' },
    }), []) || [];
  }

  /**
   * Tickets that already cover a family's work (Organise now): FreshService's
   * "Child Ticket - <title> - <notice subject>" tickets for a departure, the
   * automation's NH Laptop / NH Workstation tickets for a new hire. Closed
   * ones count (the work is done); deleted and spam do not. Reads only.
   */
  async _existingWork(ticket, c, kind, settings, tz, { nhTickets = null } = {}) {
    const ws = ticket.workspaceId;
    const found = [];
    if (kind === 'offboarding') {
      const known = new Map();
      for (const name of ['offboarding_standard', 'offboarding_after_fact']) {
        for (const item of settings.templates?.[name] || []) if (!known.has(item.title.toLowerCase())) known.set(item.title.toLowerCase(), item);
      }
      const subject = String(ticket.subject || '');
      const rows = subject ? await soft(() => prisma.ticket.findMany({
        where: {
          workspaceId: ws,
          id: { not: ticket.id },
          subject: { startsWith: 'Child Ticket', contains: subject.slice(0, 150) },
          createdAt: { gte: new Date(new Date(ticket.createdAt || Date.now()).getTime() - 86400e3) },
        },
        select: { id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true, status: true, assignedTechId: true },
        take: 30,
        orderBy: { id: 'asc' },
      }), []) || [] : [];
      for (const t of rows) {
        if (['Deleted', 'Spam'].includes(t.status)) continue;
        const at = t.subject.indexOf(subject.slice(0, 150));
        if (!t.subject.startsWith('Child Ticket') || at < 0) continue;
        const title = t.subject.slice('Child Ticket'.length, at).replace(/^[\s\-–:]+|[\s\-–:]+$/g, '').replace(/\s+/g, ' ');
        if (!title) continue;
        const item = known.get(title.toLowerCase());
        found.push({ key: item?.key || slugKey(title), title: item?.title || title, dueOffsetDays: item?.dueOffsetDays ?? 0, ticket: t });
      }
    } else if (kind === 'onboarding') {
      const titles = new Map((settings.templates?.onboarding || []).map((i) => [i.key, i]));
      const name = normalizePersonName(c.person || '');
      for (const t of nhTickets || await this._nhTickets(ws)) {
        if (t.id === ticket.id || ['Deleted', 'Spam'].includes(t.status)) continue;
        const nc = this.classify(t, tz);
        if (!nc || nc.type !== 'nh_automation') continue;
        const sameId = c.employeeId && nc.employeeId && String(c.employeeId) === String(nc.employeeId);
        const sameName = !(c.employeeId && nc.employeeId) && name && nc.person && normalizePersonName(nc.person) === name;
        if (!sameId && !sameName) continue;
        const key = NH_CHILD_KEY;
        if (found.some((f) => f.key === key)) continue;
        const item = titles.get(key);
        // Never carry the NH body along: it can hold the initial password.
        const card = { id: t.id, workspaceId: t.workspaceId, origin: t.origin, nativeNumber: t.nativeNumber, freshserviceTicketId: t.freshserviceTicketId, subject: t.subject, status: t.status, assignedTechId: t.assignedTechId };
        found.push({ key, title: item?.title || 'Laptop and Workstation Setup', dueOffsetDays: item?.dueOffsetDays ?? 0, ticket: card });
      }
    }
    for (const f of found) f.terminal = await this._isTerminal(ws, f.ticket.status);
    return found;
  }

  /**
   * QA 11-09 #1 — the person's OPEN leave tickets from before this notice, in
   * this workspace. Reads only. Found by the employee # of an earlier leave
   * event (else the normalised name), by subject ("On Leave Notification:
   * <person> …", FreshService-born ones included), and by an active HR park
   * on a ticket about the person. Each: { ticketId, ref, origin, parked,
   * parkDate, parkSource, dueDate, returnDate } — dates local to `tz`.
   */
  async findLeaveTickets(notice, c, tz) {
    const ws = Number(notice.workspaceId);
    const key = normalizePersonName(c?.person || '');
    const emp = c?.employeeId ? String(c.employeeId) : null;
    if (!key && !emp) return [];
    const before = notice.createdAt ? new Date(notice.createdAt).getTime() : null;
    const select = {
      id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true, descriptionText: true,
      status: true, dueBy: true, createdAt: true, parkedUntil: true, requester: { select: { email: true } },
    };

    // 1. Earlier leave events: the employee # first, else the name.
    const events = await soft(() => prisma.hrLifecycleEvent.findMany({
      where: { workspaceId: ws, noticeType: { in: ['leave', 'leave_change'] } },
      orderBy: { id: 'desc' },
      take: 500,
      select: { id: true, ticketId: true, person: true, decision: true, details: true },
    }), []);
    const others = (events || []).filter((e) => e.ticketId && e.ticketId !== notice.id);
    const byEmp = emp ? others.filter((e) => String(e.details?.classification?.employeeId || '') === emp) : [];
    const mine = byEmp.length ? byEmp : others.filter((e) => key && normalizePersonName(e.person || e.details?.classification?.person || '') === key);
    const eventReturn = new Map(); // ticket id → the return its own notice stated
    for (const e of mine) {
      if (!eventReturn.has(e.ticketId) && leaveReturnDate(e.details?.classification)) eventReturn.set(e.ticketId, leaveReturnDate(e.details.classification));
    }
    // A ticket an earlier change notice already moved: its return is that move's.
    const moved = new Map();
    for (const e of others) {
      const p = e.details?.plan;
      if (['leave_extended', 'leave_shortened'].includes(e.decision) && p?.matched?.ticketId && p.toReturn && !moved.has(p.matched.ticketId)) moved.set(p.matched.ticketId, p.toReturn);
    }

    // 2. By subject, and 3. by an active HR park on a ticket about the person.
    const bySubject = c?.person ? await soft(() => prisma.ticket.findMany({
      where: { workspaceId: ws, id: { not: notice.id }, subject: { contains: String(c.person).trim(), mode: 'insensitive' } },
      select, orderBy: { id: 'desc' }, take: 25,
    }), []) : [];
    const hrParks = await soft(() => prisma.ticketPark.findMany({
      where: { workspaceId: ws, endedAt: null, source: 'suggested_hr' },
      select: { ticketId: true, reason: true },
      take: 500,
    }), []);
    const leaveParkIds = (hrParks || []).filter((p) => /leave/i.test(p.reason || '')).map((p) => p.ticketId);
    const ids = [...new Set([...mine.map((e) => e.ticketId), ...leaveParkIds].filter((id) => id && id !== notice.id))];
    const byId = ids.length ? await soft(() => prisma.ticket.findMany({ where: { workspaceId: ws, id: { in: ids } }, select, take: 200 }), []) : [];
    const fromEvents = new Set(mine.map((e) => e.ticketId));
    const parkIds = new Set(leaveParkIds);

    const named = key ? new RegExp(`(^|\\s)${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`) : null;
    const pool = new Map();
    for (const t of [...(bySubject || []), ...(byId || [])]) {
      if (!t || t.id === notice.id || pool.has(t.id)) continue;
      const aboutPerson = Boolean(named && named.test(normalizePersonName(t.subject)));
      const ok = fromEvents.has(t.id)
        || (leavePersonFromSubject(t.subject) === key)
        || (parkIds.has(t.id) && aboutPerson);
      if (ok) pool.set(t.id, t);
    }

    const parks = await this._parkService().catch(() => null);
    const out = [];
    for (const t of pool.values()) {
      if (before && t.createdAt && new Date(t.createdAt).getTime() >= before) continue;
      if (await this._isTerminal(ws, t.status)) continue;
      const park = parks?.activePark ? await soft(() => parks.activePark(t.id)) : null;
      const until = park?.until || t.parkedUntil || null;
      const own = this.classify(t, tz);
      out.push({
        ticketId: t.id,
        ref: ticketDisplayRef(t),
        origin: t.origin || null,
        parked: Boolean(until),
        parkDate: until ? localDate(until, tz) : null,
        parkSource: park?.source || (until ? 'suggested_hr' : null),
        dueDate: t.dueBy ? localDate(t.dueBy, tz) : null,
        returnDate: moved.get(t.id) || eventReturn.get(t.id) || leaveReturnDate(own) || null,
      });
    }
    return out;
  }

  async findOpenFamily(workspaceId, kind, c) {
    const ws = Number(workspaceId);
    if (c?.employeeId) {
      const byId = await soft(() => prisma.hrLifecycleFamily.findFirst({
        where: { workspaceId: ws, kind, status: 'open', employeeId: String(c.employeeId) }, orderBy: { id: 'desc' },
      }));
      if (byId) return byId;
    }
    const key = normalizePersonName(c?.person);
    if (!key) return null;
    return soft(() => prisma.hrLifecycleFamily.findFirst({
      where: { workspaceId: ws, kind, status: 'open', personKey: key }, orderBy: { id: 'desc' },
    }));
  }

  /**
   * The newest family Shadow recorded for this person and kind (employee id
   * first, then the normalised name), excluding the ticket being handled.
   * Returns { eventId, ref, plan } or null.
   */
  async _findShadowFamily(workspaceId, kind, c, ticketId) {
    const ws = Number(workspaceId);
    const rows = await soft(() => prisma.hrLifecycleEvent.findMany({
      where: { workspaceId: ws, mode: 'observe', decision: { in: ['create_family', 'create_family_after_the_fact'] }, ticketId: { not: Number(ticketId) || undefined }, createdAt: { gte: new Date(Date.now() - 180 * 86400e3) } },
      orderBy: { id: 'desc' },
      take: 200,
      select: { id: true, ticketId: true, person: true, details: true },
    }), []);
    const key = normalizePersonName(c?.person || c?.username || '');
    const emp = c?.employeeId ? String(c.employeeId) : null;
    const hit = rows.find((r) => r.details?.plan?.familyKind === kind && emp && String(r.details?.classification?.employeeId || '') === emp)
      || rows.find((r) => r.details?.plan?.familyKind === kind && key && normalizePersonName(r.person || '') === key);
    if (!hit) return null;
    const parent = hit.ticketId ? await soft(() => prisma.ticket.findUnique({ where: { id: hit.ticketId }, select: { id: true, origin: true, nativeNumber: true, freshserviceTicketId: true } })) : null;
    return { eventId: hit.id, ref: parent ? ticketDisplayRef(parent) : `ticket ${hit.ticketId}`, plan: hit.details?.plan || null };
  }

  /** Family members with their live ticket rows (+ the parent as role 'parent'). */
  async _familyTickets(family) {
    const members = await soft(() => prisma.hrLifecycleFamilyMember.findMany({ where: { familyId: family.id }, orderBy: { id: 'asc' } }), []);
    const ids = [...new Set([family.parentTicketId, ...members.map((m) => m.ticketId)].filter(Boolean))];
    const rows = ids.length ? await soft(() => prisma.ticket.findMany({
      where: { id: { in: ids }, workspaceId: family.workspaceId },
      select: {
        id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true, status: true,
        dueBy: true, assignedTechId: true, parkedUntil: true, assignedTech: { select: { id: true, name: true } },
      },
    }), []) : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const parent = family.parentTicketId ? byId.get(family.parentTicketId) || null : null;
    const list = [];
    for (const m of members) {
      const t = byId.get(m.ticketId);
      if (!t) continue;
      list.push({ member: m, ticket: t, terminal: await this._isTerminal(family.workspaceId, t.status) });
    }
    return { parent, parentTerminal: parent ? await this._isTerminal(family.workspaceId, parent.status) : true, members: list };
  }

  /**
   * Open onboarding children made before their template was renamed take the
   * title, subject, intro, field list and due date Settings has now (Vahid,
   * 27 Oct 2026: Laptop → User Creation, Workstation → Laptop and
   * Workstation Setup). Only TP-born children get a new subject and body, and
   * a body is rewritten only while it still opens with an intro this service
   * wrote. Owners, sleep and links are kept. dryRun reports without writing.
   */
  async retitleOnboardingChildren(workspaceId, { dryRun = true } = {}) {
    const ws = Number(workspaceId);
    const settings = await this.getSettings(ws, { withTechs: false });
    const items = new Map((settings.templates.onboarding || []).map((i) => [i.key, i]));
    const tz = await this._timeZone(ws);
    const svc = await this._ticketService();
    const families = await prisma.hrLifecycleFamily.findMany({ where: { workspaceId: ws, kind: 'onboarding', status: 'open' }, orderBy: { id: 'asc' }, take: 200 });
    const report = [];
    for (const family of families) {
      const fam = await this._familyTickets(family);
      const notice = fam.parent ? await this._loadTicket(fam.parent.id, ws) : null;
      const c = (notice && this.classify(notice, tz)) || { person: family.personName, office: family.office };
      const date = dateOnly(family.effectiveDate);
      for (const m of fam.members) {
        const item = items.get(m.member.templateKey);
        if (m.member.role !== 'child' || m.terminal || !item) continue;
        const from = m.member.title;
        const row = { familyId: family.id, person: family.personName, ref: ticketDisplayRef(m.ticket), from, to: item.title, assignee: m.ticket.assignedTech?.name || null, changed: [] };
        if (from === item.title && m.member.dueOffsetDays === item.dueOffsetDays) continue;
        // A taken-in FreshService / NH ticket keeps its own title: it was the
        // other kind of work under the old keys.
        if (!this._isNative(m.ticket)) { report.push({ ...row, skipped: 'not TP-born' }); continue; }
        const t = await this._loadTicket(m.ticket.id, ws);
        const patch = {};
        const prefix = `Child Ticket - ${from} - `;
        if (t && from !== item.title && String(t.subject || '').startsWith(prefix)) {
          patch.subject = `Child Ticket - ${item.title} - ${t.subject.slice(prefix.length)}`.slice(0, 500);
        }
        const ours = Object.values(CHILD_INTRO).concat(Object.values(OLD_CHILD_INTRO)).flatMap((v) => Object.values(v)).some((intro) => String(t?.description || '').includes(esc(intro)));
        if (t && notice && ours) {
          patch.description = childDescription({ key: m.member.templateKey, title: item.title, familyKind: 'onboarding', c, effectiveDate: date, notice });
        }
        const due = date && m.member.dueOffsetDays !== item.dueOffsetDays ? addDays(date, item.dueOffsetDays) : null;
        if (patch.subject) row.changed.push('subject');
        if (patch.description) row.changed.push('description');
        if (from !== item.title) row.changed.push('title');
        if (due) row.changed.push(`due ${due}`);
        report.push(row);
        if (dryRun) continue;
        const out = { warnings: [] };
        await prisma.hrLifecycleFamilyMember.update({ where: { id: m.member.id }, data: { title: item.title, dueOffsetDays: item.dueOffsetDays } });
        if (t && Object.keys(patch).length) {
          await svc.updateTicketFields(t.id, ws, patch, HR_LIFECYCLE_ACTOR, { emitEvent: false }).catch((err) => out.warnings.push(err.message));
        }
        if (due) await this._setDue(t, due, tz, out);
        if (from !== item.title) {
          await this._note(m.ticket, `<p><strong>Onboarding:</strong> renamed from ${esc(from)} to ${esc(item.title)}${item.dueOffsetDays < 0 ? `, due ${-item.dueOffsetDays} days before the start date` : ''}. Nothing else changed.</p>`, out);
        }
        row.warnings = out.warnings;
      }
    }
    return report;
  }

  // ------------------------------------------------------------ entry points

  /**
   * The ticket.created hook (ticketLifecycleNotificationService). Fire and
   * forget: never throws, returns the recorded event or null.
   */
  async onTicketCreated(ticketId, workspaceId) {
    try {
      if (!isAvailable(workspaceId)) return null;
      const mode = await this.getMode(workspaceId);
      if (mode === 'off') return null;
      return await this.handleTicket(ticketId, workspaceId, { mode });
    } catch (err) {
      logger.warn(`HR lifecycle: ticket ${ticketId} not handled: ${err.message}`);
      return null;
    }
  }

  /** Classify + plan without writing anything (POST /preview). */
  async preview(ticketId, workspaceId) {
    const ticket = await this._loadTicket(ticketId, workspaceId);
    if (!ticket) throw new NotFoundError('Ticket not found in this workspace');
    const tz = await this._timeZone(workspaceId);
    const c = this.classify(ticket, tz);
    if (!c) return { ticketId: ticket.id, ref: ticketDisplayRef(ticket), classification: null, plan: null };
    const settings = await this.getSettings(workspaceId);
    const shadow = (await this.getMode(workspaceId)) !== 'live';
    return { ticketId: ticket.id, ref: ticketDisplayRef(ticket), classification: c, plan: await this.plan(ticket, c, settings, tz, { shadow }) };
  }

  classify(ticket, tz) {
    return classifyHrNotice({
      subject: ticket.subject,
      text: ticket.descriptionText || String(ticket.description || '').replace(/<[^>]+>/g, ' '),
      requesterEmail: ticket.requester?.email || null,
      createdAt: ticket.createdAt,
      timeZone: tz,
    });
  }

  async handleTicket(ticketId, workspaceId, { mode = 'observe', force = false } = {}) {
    const ws = Number(workspaceId);
    const key = `${ws}:${ticketId}`;
    if (this._inFlight.has(key)) return null;
    this._inFlight.add(key);
    try {
      const ticket = await this._loadTicket(ticketId, ws);
      if (!ticket) return null;
      if (!force && ticket.createdAt && Date.now() - new Date(ticket.createdAt).getTime() > RECENT_DAYS * 86400e3) return null;
      const tz = await this._timeZone(ws);
      const c = this.classify(ticket, tz);
      if (!c) return null;
      const seen = await soft(() => prisma.hrLifecycleEvent.findFirst({
        where: { workspaceId: ws, ticketId: ticket.id, mode, outcome: { in: ['done', 'recorded'] } }, select: { id: true },
      }));
      if (seen && !force) return null;
      const settings = await this.getSettings(ws);
      const plan = await this.plan(ticket, c, settings, tz, { shadow: mode !== 'live' });
      if (mode !== 'live') {
        return this._record(ws, { ticket, c, plan, mode: 'observe', outcome: 'recorded', summary: `Would: ${plan.summary}` });
      }
      return await this.execute(ticket, c, plan, settings, tz);
    } finally {
      this._inFlight.delete(key);
    }
  }

  /** What a notice would do. Reads only. */
  async plan(ticket, c, settings, tz, { shadow = false, adopt = false, nhTickets = null, asOf = null } = {}) {
    const ws = ticket.workspaceId;
    const fx = NOTICE_EFFECT[c.type];
    const person = c.person || c.username || 'this person';
    if (!fx) return { decision: 'ignored', summary: 'Not a lifecycle notice' };

    // QA 11-09 #1: leave notices — a change to a leave under way extends the
    // ticket IT already holds; nothing is ever due or parked in the past.
    if (fx.family === 'leave') {
      const now = asOf ? new Date(asOf) : new Date();
      const candidates = isLeaveChange(c) ? await this.findLeaveTickets(ticket, c, tz) : null;
      return planLeaveNotice({
        c, side: settings.leave || {}, noticeTicketId: ticket.id, noticeRef: ticketDisplayRef(ticket),
        candidates, today: localDate(now, tz), now, timeZone: tz,
      });
    }

    if (fx.effect === 'notice') {
      const side = fx.family === 'leave' ? settings.leave : settings.officeChange;
      const what = fx.family === 'leave' ? (c.type === 'leave_change' ? `leave ${c.changed} date change` : 'leave') : 'transfer';
      return {
        decision: 'notice_is_ticket',
        familyKind: fx.family,
        notice: { ticketId: ticket.id, assigneeTechId: side.assigneeTechId || null, dueDate: c.date || null, park: side.park !== false },
        summary: `${person}: ${what} — the notice is the ticket${c.date ? `, due ${fmtDay(c.date)}` : ''}${side.assigneeTechId ? ', assigned per settings' : ''}${side.park !== false && c.date ? ', parked until its lead time' : ''}`,
      };
    }

    let family = await this.findOpenFamily(ws, fx.family, c);
    // Organise now: this notice's own family with no ticket in it (every child
    // failed) is not a family yet; the notice is planned as new.
    if (family && adopt && family.parentTicketId === ticket.id && ['onboarding', 'offboarding'].includes(family.kind)) {
      const held = await soft(() => prisma.hrLifecycleFamilyMember.count({ where: { familyId: family.id } }), null);
      if (held === 0) family = null;
    }
    // Shadow (1 Oct 2026): no real families exist, so a follow-up notice
    // looks for the family Shadow RECORDED for the same person and says what
    // Live would do to it — otherwise every NH ticket, date change and
    // cancellation would read "no family" and the rehearsal would mislead.
    const shadowFamily = !family && shadow ? await this._findShadowFamily(ws, fx.family, c, ticket.id) : null;
    if (shadowFamily) {
      const sp = shadowFamily.plan;
      const from = shadowFamily.ref;
      const tag = ` (from the family Shadow recorded on ${from})`;
      if (fx.effect === 'create') {
        return { decision: 'duplicate_linked', familyKind: fx.family, shadowOf: shadowFamily.eventId, summary: `${person}: HR sent this ${FAMILY_KIND_LABEL[fx.family]} notice again — would link to the open family, no new children${tag}` };
      }
      if (fx.effect === 'link') {
        return { decision: 'link_nh', familyKind: fx.family, shadowOf: shadowFamily.eventId, parentTicketId: sp?.parent?.ticketId || null, nhKind: c.nhKind, summary: `${person}: NH ${c.nhKind === 'workstation' ? 'Workstation' : 'Laptop'} ticket would be linked to the onboarding family, no new child${tag}` };
      }
      if (fx.effect === 'cancel') {
        const n = (sp?.children || []).length;
        return { decision: 'cancel_family', familyKind: fx.family, shadowOf: shadowFamily.eventId, closes: [], summary: `${person}: ${fx.family === 'onboarding' ? 'no longer starting' : 'no longer departing'} — would close the parent and ${n} ${n === 1 ? 'child' : 'children'}${tag}` };
      }
      if (fx.effect === 'move' || fx.effect === 'office') {
        if (!c.date && fx.effect === 'move') return { decision: 'no_date', familyKind: fx.family, shadowOf: shadowFamily.eventId, summary: `${person}: the change notice has no clear new date — left for a person${tag}` };
        const shadowFam = { kind: fx.family, afterTheFact: sp?.afterTheFact === true, details: { noticeDate: sp?.noticeDate || null }, createdAt: null };
        const calendar = c.date ? await this._calendarFor(ws, fx.family) : null;
        const due = (role, offsetDays = 0) => this._memberDue(shadowFam, { role, offsetDays, date: c.date, settings, calendar, tz, floor: localDate(new Date(), tz) });
        const moves = c.date ? [
          ...(sp?.parent ? [{ ticketId: sp.parent.ticketId, role: 'parent', dueDate: due('parent') }] : []),
          ...(sp?.children || []).map((ch) => ({ ticketId: null, title: ch.title, role: 'child', ...(ch.holdForHr ? { dueDate: null, holdForHr: true } : { dueDate: due('child', ch.dueOffsetDays || 0) }) })),
        ] : [];
        const fromDate = sp?.effectiveDate || sp?.parent?.dueDate || null;
        return {
          decision: fx.effect === 'office' ? 'office_changed' : 'move_dates',
          familyKind: fx.family, shadowOf: shadowFamily.eventId, fromDate, toDate: c.date || null, office: c.office || null, moves,
          summary: moves.length
            ? `${person}: would move ${moves.length} open tickets${fromDate ? ` from ${fmtDay(fromDate)}` : ''} to ${fmtDay(c.date)} and note each${fx.effect === 'office' && c.office ? `; office now ${c.office}` : ''}${tag}`
            : `${person}: office changed${c.office ? ` to ${c.office}` : ''} — would note every open ticket${tag}`,
        };
      }
    }

    if (fx.effect === 'create') {
      if (family) {
        // QA 10-27 #6: HR re-sends a notice to correct it (a new start date,
        // status, office…) without telling IT. The latest notice wins: the
        // family follows it and the owners are told what changed.
        const changes = await this._noticeChanges(family, ticket, c);
        if (changes.length) {
          const dateChange = changes.find((x) => x.field === 'date');
          const officeChange = changes.find((x) => x.field === 'office');
          const fam = await this._familyTickets(family);
          const openChildren = fam.members.filter((m) => !m.terminal && m.member.role === 'child');
          const calendar = dateChange ? await this._calendarFor(ws, family.kind) : null;
          const due = (role, offsetDays = 0) => this._memberDue(family, { role, offsetDays, date: c.date, settings, calendar, tz, floor: localDate(new Date(), tz) });
          const moves = dateChange ? [
            ...(fam.parent && !fam.parentTerminal ? [{ ticketId: fam.parent.id, ref: ticketDisplayRef(fam.parent), dueDate: due('parent'), role: 'parent' }] : []),
            ...openChildren.map((m) => this._childMove(family, m, due)),
          ] : [];
          return {
            decision: 'hr_correction',
            familyId: family.id,
            familyKind: fx.family,
            fromDate: dateOnly(family.effectiveDate),
            toDate: dateChange ? c.date : null,
            office: officeChange ? (c.office || officeChange.to) : null,
            changes,
            moves,
            summary: `${person}: HR sent a corrected ${FAMILY_KIND_LABEL[fx.family]} notice (${changesText(changes)})${moves.length ? ` — ${moves.length} open ${moves.length === 1 ? 'ticket' : 'tickets'} moved` : ''}; the owners were told`,
          };
        }
        return { decision: 'duplicate_linked', familyId: family.id, familyKind: fx.family, summary: `${person}: HR sent this ${FAMILY_KIND_LABEL[fx.family]} notice again — linked to the open family (no new children)` };
      }
      const afterTheFact = fx.family === 'offboarding' && Boolean(c.effectiveImmediately || (c.date && c.noticeDate && c.date <= c.noticeDate));
      const template = fx.family === 'onboarding' ? 'onboarding' : (afterTheFact ? 'offboarding_after_fact' : 'offboarding_standard');
      // After the fact the last day is already past: the work is due from today.
      const baseDate = c.date ? (c.noticeDate && c.date < c.noticeDate ? c.noticeDate : c.date) : (afterTheFact ? c.noticeDate : null);
      // QA 11-05 #6: one rule for every due date of the family (familyDueDate).
      const calendar = await this._calendarFor(ws, fx.family);
      const today = localDate(new Date(), tz);
      const dueOf = (role, offsetDays = 0) => familyDueDate({
        kind: fx.family, afterTheFact, role, offsetDays, date: c.date || null, noticeDate: c.noticeDate || null,
        parentDueOffsetDays: settings.parentDueOffsetDays, calendar, floor: fx.family === 'offboarding' ? today : null,
      });
      const children = [];
      let byOffice = null;
      const childOf = async (item) => {
        const ids = assigneeIds(item);
        // A new hire's children with no assignee of their own go by office: one person for the hire.
        const office = fx.family === 'onboarding' && !ids.length && !item.groupId;
        if (office && !byOffice) byOffice = await this._pickForOffice(ws, settings, c.office, tz);
        return {
          key: item.key,
          title: item.title,
          dueOffsetDays: item.dueOffsetDays,
          dueDate: dueOf('child', item.dueOffsetDays),
          assigneeTechId: office ? byOffice.techId : await this._pickAssignee(ws, item, tz),
          ...(office && byOffice.techId ? { byOffice: byOffice.label } : {}),
          ...(ids.length > 1 ? { assigneeTechIds: ids } : {}),
          groupId: item.groupId || null,
          categoryId: item.categoryId || null,
          subcategoryId: item.categoryId ? item.subcategoryId || null : null,
          subject: `Child Ticket - ${item.title} - ${ticket.subject}`.slice(0, 500),
        };
      };
      for (const item of settings.templates[template] || []) children.push(await childOf(item));
      const existing = adopt ? await this._existingWork(ticket, c, fx.family, settings, tz, { nhTickets }) : [];
      // QA 12-08 #1: one account task when the exit is planned, Phase II only after the fact.
      // Organise now: when FreshService already made a Disable or Decommission ticket for a
      // planned exit, the two template rows stay apart so each is taken in (or filled) as before.
      const splitAccount = !afterTheFact && existing.some((e) => e.key === 'disable_account' || e.key === PHASE2_KEY);
      const account = fx.family === 'offboarding' && !splitAccount
        ? await this._planAccount(children, { afterTheFact, settings, ticket, c, person, childOf })
        : null;
      // Organise now: tickets that already exist are taken in, never duplicated.
      if (adopt) {
        const card = (e) => ({ adoptTicketId: e.ticket.id, adoptRef: ticketDisplayRef(e.ticket), adoptStatus: e.ticket.status, adoptClosed: e.terminal, adoptOrigin: e.ticket.origin || null });
        const used = new Set();
        for (const child of children) {
          const hit = existing.find((e) => e.key === child.key && !used.has(e.ticket.id));
          if (!hit) continue;
          used.add(hit.ticket.id);
          Object.assign(child, card(hit));
        }
        for (const e of existing) {
          if (used.has(e.ticket.id)) continue;
          const item = (settings.templates[template] || []).find((i) => i.key === e.key);
          const cat = item ? { categoryId: item.categoryId || null, subcategoryId: item.categoryId ? item.subcategoryId || null : null } : this._categoryForKey(settings, fx.family, e.key);
          children.push({ key: e.key, title: e.title, dueOffsetDays: e.dueOffsetDays, dueDate: dueOf('child', e.dueOffsetDays), assigneeTechId: null, groupId: null, subject: e.ticket.subject, ...cat, ...card(e) });
        }
      }
      const taken = children.filter((x) => x.adoptTicketId);
      const fresh = children.filter((x) => !x.adoptTicketId);
      const why = afterTheFact ? (c.effectiveImmediately ? ' (after the fact: "effective immediately")' : ' (after the fact: the notice arrived on/after the last day)') : '';
      return {
        decision: afterTheFact ? 'create_family_after_the_fact' : 'create_family',
        familyKind: fx.family,
        template,
        afterTheFact,
        effectiveDate: c.date || null,
        noticeDate: c.noticeDate || null,
        parent: { ticketId: ticket.id, assigneeTechId: settings.parentAssigneeTechId || null, dueDate: dueOf('parent') },
        children,
        ...(account ? { accountPlan: account.plan, accountNote: account.note } : {}),
        ...(account?.offsets ? { accountOffsets: account.offsets } : {}),
        ...(adopt ? { adopt: true } : {}),
        summary: adopt
          ? `${person}: ${FAMILY_KIND_LABEL[fx.family]} family — ${taken.length} existing ${taken.length === 1 ? 'ticket' : 'tickets'} taken in${taken.length ? ` (${taken.map((x) => x.title).join(', ')})` : ''}, ${fresh.length} created${fresh.length ? ` (${fresh.map((x) => x.title).join(', ')})` : ''}${baseDate ? `, due ${fmtDay(baseDate)}` : ', no date in the notice'}${why}`
          : `${person}: ${FAMILY_KIND_LABEL[fx.family]} family with ${children.length} ${children.length === 1 ? 'child' : 'children'} (${children.map((x) => x.title).join(', ')})${baseDate ? `, due ${fmtDay(baseDate)}` : ', no date in the notice'}${why}`,
      };
    }

    if (!family) {
      return { decision: 'no_family', familyKind: fx.family, summary: `${person}: no open ${FAMILY_KIND_LABEL[fx.family]} family to ${fx.effect === 'link' ? 'link to' : 'update'} — left for a person` };
    }
    const fam = await this._familyTickets(family);
    const open = fam.members.filter((m) => !m.terminal);
    const openChildren = open.filter((m) => m.member.role === 'child');

    if (fx.effect === 'move' || (fx.effect === 'office' && c.date && c.date !== dateOnly(family.effectiveDate))) {
      if (!c.date) return { decision: 'no_date', familyId: family.id, familyKind: fx.family, summary: `${person}: the change notice has no clear new date — left for a person` };
      const calendar = await this._calendarFor(ws, family.kind);
      const due = (role, offsetDays = 0) => this._memberDue(family, { role, offsetDays, date: c.date, settings, calendar, tz, floor: localDate(new Date(), tz) });
      const moves = [
        ...(fam.parent && !fam.parentTerminal ? [{ ticketId: fam.parent.id, ref: ticketDisplayRef(fam.parent), dueDate: due('parent'), role: 'parent' }] : []),
        ...openChildren.map((m) => this._childMove(family, m, due)),
      ];
      return {
        decision: fx.effect === 'office' ? 'office_changed' : 'move_dates',
        familyId: family.id,
        familyKind: fx.family,
        fromDate: dateOnly(family.effectiveDate),
        toDate: c.date,
        office: c.office || null,
        moves,
        summary: `${person}: move ${moves.length} open ${moves.length === 1 ? 'ticket' : 'tickets'}${family.effectiveDate ? ` from ${fmtDay(dateOnly(family.effectiveDate))}` : ''} to ${fmtDay(c.date)}${fx.effect === 'office' && c.office ? `; office now ${c.office}` : ''}`,
      };
    }
    if (fx.effect === 'office') {
      return { decision: 'office_changed', familyId: family.id, familyKind: fx.family, office: c.office || null, moves: [], summary: `${person}: office changed${c.office ? ` to ${c.office}` : ''} — note on every open ticket` };
    }
    if (fx.effect === 'cancel') {
      return {
        decision: 'cancel_family',
        familyId: family.id,
        familyKind: fx.family,
        closes: [
          ...openChildren.map((m) => ({ ticketId: m.ticket.id, ref: ticketDisplayRef(m.ticket), role: 'child' })),
          ...(fam.parent && !fam.parentTerminal ? [{ ticketId: fam.parent.id, ref: ticketDisplayRef(fam.parent), role: 'parent' }] : []),
        ],
        summary: `${person}: ${fx.family === 'onboarding' ? 'no longer starting' : 'no longer departing'} — close the parent and ${openChildren.length} open ${openChildren.length === 1 ? 'child' : 'children'}`,
      };
    }
    if (fx.effect === 'link') {
      return {
        decision: 'link_nh',
        familyId: family.id,
        familyKind: fx.family,
        parentTicketId: family.parentTicketId,
        nhKind: c.nhKind,
        summary: `${person}: NH ${c.nhKind === 'workstation' ? 'Workstation' : 'Laptop'} ticket linked to the onboarding family (no new child)`,
      };
    }
    return { decision: 'ignored', summary: 'Nothing to do' };
  }

  /** QA 12-08 #1: a Phase II task made after the fact waits for HR — no date moves it. */
  _waitsForHr(family, member) {
    return family?.details?.accountPlan === 'phase2' && member?.role === 'child' && member?.templateKey === PHASE2_KEY;
  }

  /** One open child's move when the family date changes (a Phase II task waiting for HR keeps no date). */
  _childMove(family, m, due) {
    const base = { ticketId: m.ticket.id, ref: ticketDisplayRef(m.ticket), role: 'child' };
    if (this._waitsForHr(family, m.member)) return { ...base, dueDate: null, holdForHr: true };
    return { ...base, dueDate: due('child', m.member.dueOffsetDays || 0) };
  }

  /**
   * QA 12-08 #1 — shape the account work of a new offboarding family, in place
   * in `children` (the list just built from the template). Reads only.
   *   planned        Disable Account + Decommissioning Account → ONE task where
   *                  Disable Account stood (its people, category and sleep),
   *                  DUE ON THE DECOMMISSION DATE (the last step), listing both
   *                  steps with their dates. On the last day it gets a "Step 1
   *                  today" note; closed before the decommission date, a dated
   *                  Phase II child carries on (accountSweep).
   *   after the fact Phase II only, with no due date (waits for HR), its people
   *                  and category from the after-the-fact list's decommission
   *                  row, else the standard list's (decommission, then disable)
   * Returns { plan: 'combined' | 'phase2', note, offsets? } or null (no account rows to shape).
   */
  async _planAccount(children, { afterTheFact, settings, ticket, c, person, childOf }) {
    if (!afterTheFact) {
      const dis = children.find((x) => x.key === 'disable_account');
      const dec = children.find((x) => x.key === PHASE2_KEY);
      if (!dis || !dec) return null;
      const combined = {
        ...dis,
        key: ACCOUNT_KEY,
        title: ACCOUNT_TITLE,
        // QA 12-08 review: the task ends with the decommission, so that is its due date.
        dueOffsetDays: dec.dueOffsetDays,
        dueDate: dec.dueDate,
        subject: `Child Ticket - ${ACCOUNT_TITLE} — ${person} - ${ticket.subject}`.slice(0, 500),
        steps: accountSteps({ disableDue: dis.dueDate, disableOffsetDays: dis.dueOffsetDays, decommissionDue: dec.dueDate, decommissionOffsetDays: dec.dueOffsetDays }),
      };
      children.splice(children.indexOf(dis), 1, combined);
      children.splice(children.indexOf(dec), 1);
      const noDate = c.date ? '' : ' The notice gives no last day, so it is handled as a planned exit (as before): the account task waits for the date.';
      return {
        plan: 'combined',
        offsets: { disable: Number(dis.dueOffsetDays) || 0, decommission: Number(dec.dueOffsetDays) || 0 },
        note: `Planned exit (HR wrote before the last day): one account task covers disabling the account and then decommissioning it (Phase II); it is due on the decommission date.${noDate}`,
      };
    }
    // An after-the-fact list that carries its own decommission row keeps its people; the date never applies.
    const own = children.find((x) => x.key === PHASE2_KEY);
    if (own) children.splice(children.indexOf(own), 1);
    const std = settings.templates?.offboarding_standard || [];
    const after = settings.templates?.offboarding_after_fact || [];
    const source = own ? null : (after.find((i) => i.key === PHASE2_KEY) || std.find((i) => i.key === PHASE2_KEY) || std.find((i) => i.key === 'disable_account') || null);
    // No account row anywhere: no account work to plan (as documented).
    if (!own && !source) return null;
    const base = own || await childOf(source);
    children.push({
      ...base,
      key: PHASE2_KEY,
      title: PHASE2_TITLE,
      dueOffsetDays: 0,
      dueDate: null,
      holdForHr: true,
      subject: `Child Ticket - ${PHASE2_TITLE} — ${person} — ${PHASE2_SUBJECT_TAIL} - ${ticket.subject}`.slice(0, 500),
    });
    return { plan: 'phase2', note: `${PHASE2_HOLD_TEXT} ${PARENT_WAITS_TEXT}` };
  }

  async _record(workspaceId, { ticket, c, plan, mode, outcome, summary, familyId = null, details = {}, actor = null }) {
    const safeClassification = c ? Object.fromEntries(Object.entries(c).filter(([, v]) => v !== null && v !== undefined)) : null;
    const row = await soft(() => prisma.hrLifecycleEvent.create({
      data: {
        workspaceId: Number(workspaceId),
        ticketId: ticket?.id ?? null,
        familyId: familyId ?? plan?.familyId ?? null,
        mode,
        noticeType: c?.type || plan?.noticeType || 'manual',
        subject: ticket?.subject ? String(ticket.subject).slice(0, 500) : null,
        person: c?.person || c?.username || details.person || null,
        decision: plan?.decision || 'none',
        outcome,
        summary: summary ? stripSecrets(summary).slice(0, 4000) : null,
        details: { classification: safeClassification, plan: plan || null, ...details },
        actor: actor || HR_LIFECYCLE_ACTOR.name,
      },
    }));
    logger.info(`HR lifecycle [${mode}] ws ${workspaceId} ticket ${ticket?.id ?? '-'}: ${plan?.decision || 'none'} (${outcome})`);
    return row;
  }

  // ------------------------------------------------------------ live execution

  async execute(ticket, c, plan, settings, tz, { actor = null } = {}) {
    const ws = ticket.workspaceId;
    const out = { warnings: [], created: [], adopted: [] };
    let familyId = plan.familyId || null;
    let outcome = 'done';
    try {
      // QA 11-05 #5: every HR notice (a family's parent, a re-send, a change,
      // leave, transfer) gets its kind's category when it has none.
      // QA 11-05b #2: a family's master ticket (create, after the fact, and
      // Organise now) gets its FAMILY's category, whatever the notice's own
      // type reads as; one the AI set is replaced, one a person set is kept.
      const isFamilyParent = plan.decision === 'create_family' || plan.decision === 'create_family_after_the_fact';
      if (isFamilyParent) {
        await this._applyCategory(ticket, this._familyCategory(settings, plan.familyKind), out, { replace: true });
      } else if (c?.type && NOTICE_TYPE_GROUP[c.type] && plan.decision !== 'ignored') {
        await this._applyCategory(ticket, this._noticeCategory(settings, c.type), out);
      }
      switch (plan.decision) {
      case 'create_family':
      case 'create_family_after_the_fact':
        familyId = await this._createFamily(ticket, c, plan, tz, out);
        break;
      case 'duplicate_linked':
        await this._attachNotice(familyId, ticket, c, out, `HR sent this notice again. The ${plan.familyKind} is already organised on the parent ticket; no new children were created.`);
        // Nothing in it is new: closed, so it never sits in somebody's queue.
        await this._closeRepeat(ticket, out);
        break;
      case 'hr_correction':
        await this._applyCorrection(familyId, ticket, c, plan, settings, tz, out);
        break;
      case 'move_dates':
      case 'office_changed':
        await this._moveFamily(familyId, ticket, c, plan, tz, out);
        break;
      case 'cancel_family':
        await this._cancelFamily(familyId, ticket, c, plan, out);
        break;
      case 'link_nh':
        await this._linkNh(familyId, ticket, c, plan, out);
        break;
      case 'notice_is_ticket':
        await this._handleNotice(ticket, c, plan, tz, out);
        break;
      case 'leave_extended':
      case 'leave_shortened':
      case 'leave_repeat':
        if (!(await this._mergeLeave(ticket, c, plan, tz, out))) outcome = 'skipped';
        break;
      case 'leave_change_ambiguous':
        await this._note(ticket, `<p><strong>Leave:</strong> ${esc(plan.summary)}. Nothing was moved: pick the right ticket, move its park to the new return and close this notice.</p>`, out);
        outcome = 'skipped';
        break;
      case 'no_family':
      case 'no_date':
        await this._note(ticket, `<p><strong>Onboarding / Offboarding:</strong> ${esc(plan.summary)}.</p>`, out);
        outcome = 'skipped';
        break;
      default:
        outcome = 'skipped';
      }
    } catch (err) {
      outcome = 'failed';
      out.warnings.push(err.message);
      logger.warn(`HR lifecycle: ${plan.decision} for ticket ${ticket.id} failed: ${err.message}`);
    }
    // The planner's own warnings (a date in the past, several matches) go on the event too.
    for (const w of plan.warnings || []) if (!out.warnings.includes(w)) out.warnings.push(w);
    return this._record(ws, {
      ticket, c, plan, mode: 'live', outcome, familyId,
      summary: plan.summary + (out.warnings.length ? ` — ${out.warnings.length} warning(s)` : ''),
      details: {
        warnings: out.warnings, created: out.created,
        ...(out.adopted.length || plan.adopt ? { adopted: out.adopted, organisedBy: actor?.email || actor?.name || null } : {}),
        ...(out.leave ? { leave: out.leave } : {}),
        // QA 12-08 #2: who kept, and who lost, a ticket when the date moved.
        ...(out.owners?.length ? { owners: out.owners } : {}),
      },
      actor: actor?.email || actor?.name || null,
    });
  }

  async _createFamily(ticket, c, plan, tz, out) {
    const ws = ticket.workspaceId;
    const family = await prisma.hrLifecycleFamily.create({
      data: {
        workspaceId: ws,
        kind: plan.familyKind,
        parentTicketId: ticket.id,
        personName: String(c.person || c.username || 'Unknown').slice(0, 255),
        personKey: normalizePersonName(c.person || c.username || '') || `ticket-${ticket.id}`,
        employeeId: c.employeeId ? String(c.employeeId) : null,
        office: c.office ? String(c.office).slice(0, 120) : null,
        effectiveDate: plan.effectiveDate ? new Date(`${plan.effectiveDate}T00:00:00Z`) : null,
        afterTheFact: plan.afterTheFact === true,
        status: 'open',
        template: plan.template,
        sourceTicketIds: [ticket.id],
        details: {
          title: c.title || null, manager: c.manager || null, noticeType: c.type, effectiveImmediately: c.effectiveImmediately === true,
          // QA 11-05 #6: after the fact, the children are due business days after THIS date.
          noticeDate: c.noticeDate || plan.noticeDate || null,
          ...(plan.adopt ? { organisedLater: true } : {}),
          // QA 12-08 #1: 'combined' (one account task) | 'phase2' (decommission only, waits for HR).
          ...(plan.accountPlan ? { accountPlan: plan.accountPlan } : {}),
          // The combined task's two steps, in days after the last day (its step list follows date moves).
          ...(plan.accountOffsets ? { accountOffsets: plan.accountOffsets } : {}),
        },
      },
    });

    // QA 12-18 #4: the parent goes to the Comings & Goings owner whenever one
    // is set — organise / adopt included, even when the notice already had an
    // owner (older families adopted from FreshService kept their FS owner).
    // Organise now: a dated notice keeps its date.
    await this._assign(ticket, plan.parent.assigneeTechId, out);
    if (!(plan.adopt && ticket.dueBy)) await this._setDue(ticket, plan.parent.dueDate, tz, out);

    const body = plainBody(ticket);
    const lines = [];
    // Work that is not due to start yet sleeps with NO owner: who gets it is
    // decided when it wakes, from who is here then (Vahid, 8 Oct 2026).
    // QA 10-22 #7: each child has its own lead (job-title rules), so its own wake.
    const deferFor = async (templateKey) => {
      if (plan.afterTheFact || !plan.effectiveDate) return null;
      const opts = await this._wakeOptions(ws, plan.familyKind, null, { templateKey, title: c.title || null });
      const wake = await Promise.resolve().then(async () => (await this._parkService()).hrWakeFor(ws, plan.familyKind === 'onboarding' ? 'new_hire' : 'departure', plan.effectiveDate, opts)).catch(() => null);
      return wake && !wake.started && wake.holdUntil ? wake : null;
    };
    for (const child of plan.children) {
      if (child.adoptTicketId) {
        try {
          await prisma.hrLifecycleFamilyMember.create({
            data: { familyId: family.id, workspaceId: ws, ticketId: child.adoptTicketId, role: 'child', templateKey: child.key, title: child.title, dueOffsetDays: child.dueOffsetDays },
          });
          // FreshService's own children are already parent/child there; an NH ticket is not.
          if (plan.familyKind === 'onboarding') await this._link(ticket, { id: child.adoptTicketId, origin: child.adoptOrigin, freshserviceTicketId: null, nativeNumber: null }, out);
          // QA 11-05 #5: a taken-in ticket with no category gets its template's (one that has a category keeps it).
          if (child.categoryId) {
            await this._applyCategory({ id: child.adoptTicketId, workspaceId: ws, origin: child.adoptOrigin, nativeNumber: null, freshserviceTicketId: null }, child, out);
          }
          // QA 12-08 review: an existing Decommission ticket taken in as Phase II waits for HR too.
          if (child.holdForHr && !child.adoptClosed) await this._holdPhase2(child.adoptTicketId, ws, out);
          out.adopted.push({ ticketId: child.adoptTicketId, ref: child.adoptRef, key: child.key, title: child.title });
          lines.push(`<li>${esc(child.adoptRef)} — ${esc(child.title)} (already existed${child.adoptClosed ? ', closed' : ''})</li>`);
        } catch (err) {
          out.warnings.push(`${child.title} (${child.adoptRef}) not taken in: ${err.message}`);
        }
        continue;
      }
      const defer = await deferFor(child.key);
      try {
        const { ref } = await this._makeChild(family, ticket, c, child, {
          familyKind: plan.familyKind, effectiveDate: plan.effectiveDate, afterTheFact: plan.afterTheFact, defer, body, tz,
        }, out);
        const when = child.holdForHr ? ', no due date — waits for HR to confirm the timing' : (child.dueDate ? `, due ${fmtDay(child.dueDate)}` : '');
        lines.push(`<li>${esc(ref)} — ${esc(child.title)}${esc(when)}${defer ? `, asleep until ${esc(fmtDay(defer.wakeDate))} (assigned then)` : ''}</li>`);
      } catch (err) {
        out.warnings.push(`${child.title} child not created: ${err.message}`);
      }
    }
    await this._note(ticket, [
      `<p><strong>${plan.familyKind === 'onboarding' ? 'Onboarding' : 'Offboarding'} organised by Ticket Pulse</strong>${plan.afterTheFact ? ' (after the fact)' : ''}.</p>`,
      lines.length ? `<ul>${lines.join('')}</ul>` : '<p>No children were created — see Onboarding → Activity.</p>',
      // QA 12-08 #1: how the account work is split, and why Phase II waits.
      plan.accountNote ? `<p><strong>Account:</strong> ${esc(plan.accountNote)}</p>` : '',
      '<p>This ticket closes once every child is closed.</p>',
    ].join(''), out);

    // A fresh notice sleeps with its children (an older one keeps whatever its owner did).
    if (!plan.adopt && !plan.afterTheFact && plan.effectiveDate && !ticket.parkedUntil) {
      await this._parkUntilNeeded(ticket, plan.familyKind, plan.effectiveDate, out, { hint: { templateKey: null, title: c.title || null } });
    }

    // Onboarding: NH automation tickets that arrived before the notice join now.
    // (Organise now has already taken them in as the children themselves.)
    if (plan.familyKind === 'onboarding' && !plan.adopt) await this._adoptEarlyNh(family, ticket, c, out);
    return family.id;
  }

  /**
   * An existing ticket becomes the after-the-fact Phase II (organise now took
   * in a Decommission ticket, or a switch found a dated Phase II from an early
   * close): a TP-born one loses its due date (it waits for HR); a FreshService
   * one must keep a date (FreshService refuses none), so its note says to move
   * it once HR confirms. Never throws.
   */
  async _holdPhase2(ticketId, ws, out, lead = '') {
    const t = await this._loadTicket(ticketId, ws);
    if (!t) return;
    const ref = ticketDisplayRef(t);
    let tail = '';
    if (this._isNative(t)) {
      if (t.dueBy) {
        try {
          const svc = await this._ticketService();
          await svc.updateTicketFields(t.id, ws, { dueBy: null }, HR_LIFECYCLE_ACTOR, { emitEvent: false });
          t.dueBy = null;
          tail = ' Its due date was cleared.';
        } catch (err) {
          out.warnings.push(`${ref}: due date not cleared (${err.message})`);
        }
      }
    } else {
      tail = ' FreshService keeps a due date on every ticket: move it to the day HR confirms.';
    }
    await this._note(t, `<p><strong>Offboarding — Phase II:</strong> ${lead ? `${esc(lead)} ` : ''}${esc(PHASE2_HOLD_TEXT)}${esc(tail)}</p>`, out);
  }

  /**
   * Create one TP-born child of a family: the ticket (its owner unless it
   * sleeps, its category, its due date), the member row, the parent link and
   * the sleep until the lead time. A Phase II task (holdForHr) gets no due
   * date — one a workspace SLA stamped is cleared — and a note saying why.
   * Returns { id, ref }; throws when the ticket could not be created.
   */
  async _makeChild(family, notice, c, child, { familyKind, effectiveDate = null, afterTheFact = false, defer = null, body = plainBody(notice), tz, reuseOrphan = false }, out) {
    const ws = family.workspaceId;
    const svc = await this._ticketService();
    // A retried creation (sweep / switch) first takes the ticket an earlier try
    // made but never recorded (created, then the member row failed): same
    // subject, made since the family, and in no family. Never a second ticket.
    if (reuseOrphan) {
      const orphan = await this._orphanChild(family, child.subject);
      if (orphan) return this._recordChild(family, notice, c, child, orphan, { familyKind, effectiveDate, afterTheFact }, out);
    }
    const html = childDescription({
      key: child.key, title: child.title, familyKind, c, effectiveDate, afterTheFact, notice, body, steps: child.steps || null, holdForHr: child.holdForHr === true,
    });
    let groupFields = {};
    if (child.groupId) {
      const g = await soft(() => prisma.group.findFirst({ where: { id: child.groupId, workspaceId: ws }, select: { id: true, origin: true, freshserviceId: true } }));
      if (g?.origin === 'local') groupFields = { internalGroupId: g.id };
      else if (g?.freshserviceId) groupFields = { groupId: String(g.freshserviceId) };
    }
    const input = {
      subject: child.subject,
      description: html,
      priority: [1, 2, 3, 4].includes(Number(notice.priority)) ? Number(notice.priority) : 2,
      ...(notice.requesterId ? { requesterId: notice.requesterId } : { requesterEmail: notice.requester?.email || HR_SENDERS[0] }),
      ...(child.assigneeTechId && !defer ? { assignedTechId: child.assigneeTechId } : {}),
      ...groupFields,
      ...(child.dueDate && !child.holdForHr ? { dueBy: dueInstant(child.dueDate, tz) } : {}),
      // QA 11-05 #5: the template's category from the start.
      ...(child.categoryId ? { internalCategoryId: child.categoryId, internalSubcategoryId: child.subcategoryId || null } : {}),
      // Blank default = the normal AI routing. HR never gets an ack per child.
      runAiTriage: !defer && !child.assigneeTechId,
      notifyRequester: false,
    };
    let created;
    try {
      created = await svc.createTicket(ws, input, HR_LIFECYCLE_ACTOR);
    } catch (first) {
      let err = first;
      // 13 Nov 2026: an owner who can no longer be given tickets must never
      // cost the child. It is created with no owner and goes to AI routing.
      if (input.assignedTechId && /technician/i.test(String(err.message))) {
        out.warnings.push(`${child.title}: its owner was refused (${err.message}); created with no owner, AI routing picks one`);
        delete input.assignedTechId;
        input.runAiTriage = !defer;
        try { created = await svc.createTicket(ws, input, HR_LIFECYCLE_ACTOR); err = null; } catch (second) { err = second; }
      }
      if (err) {
        // A category retired since it was picked must never cost the child.
        if (!input.internalCategoryId) throw err;
        out.warnings.push(`${child.title}: the template's category was refused (${err.message}); created without it`);
        delete input.internalCategoryId;
        delete input.internalSubcategoryId;
        created = await svc.createTicket(ws, input, HR_LIFECYCLE_ACTOR);
      }
    }
    if (input.internalCategoryId) await this._markTemplateCategory(created.id);
    return this._recordChild(family, notice, c, child, created, { familyKind, effectiveDate, afterTheFact }, out);
  }

  /** A TP-born ticket with this subject made since the family began, in no family (a creation whose record failed), or null. */
  async _orphanChild(family, subject) {
    const since = family.createdAt ? new Date(family.createdAt) : new Date(Date.now() - 30 * 86400e3);
    const rows = await soft(() => prisma.ticket.findMany({
      where: { workspaceId: family.workspaceId, origin: 'ticketpulse', subject, createdAt: { gte: since } },
      select: { id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true, dueBy: true },
      orderBy: { id: 'asc' },
      take: 5,
    }), []) || [];
    for (const t of rows) {
      if (t.subject !== subject) continue;
      const held = await soft(() => prisma.hrLifecycleFamilyMember.findFirst({ where: { ticketId: t.id }, select: { id: true } }));
      if (!held) return t;
    }
    return null;
  }

  /** The member row, the parent link and the first steps of a child ticket that exists (_makeChild). */
  async _recordChild(family, notice, c, child, created, { familyKind, effectiveDate = null, afterTheFact = false }, out) {
    const ws = family.workspaceId;
    const svc = await this._ticketService();
    const links = await this._linkService();
    await prisma.hrLifecycleFamilyMember.create({
      data: { familyId: family.id, workspaceId: ws, ticketId: created.id, role: 'child', templateKey: child.key, title: child.title, dueOffsetDays: child.dueOffsetDays ?? 0 },
    });
    try {
      await links.setParent(created.id, ws, { parentTicketId: notice.id }, HR_LIFECYCLE_ACTOR);
    } catch (err) {
      out.warnings.push(`Linking ${child.title} to the parent failed: ${err.message}`);
    }
    const ref = created.displayRef || ticketDisplayRef(created);
    const card = { id: created.id, workspaceId: ws, origin: 'ticketpulse', nativeNumber: created.nativeNumber, freshserviceTicketId: null, parkedUntil: null };
    if (child.holdForHr) {
      // QA 12-08 #1: Phase II after the fact has no fixed date: it waits for HR.
      if (created.dueBy) {
        await svc.updateTicketFields(created.id, ws, { dueBy: null }, HR_LIFECYCLE_ACTOR, { emitEvent: false })
          .catch((err) => out.warnings.push(`${child.title}: the SLA due date was not cleared (${err.message})`));
      }
      await this._note(card, `<p><strong>Offboarding — Phase II:</strong> ${esc(PHASE2_HOLD_TEXT)}</p>`, out);
    } else if (!afterTheFact && effectiveDate) {
      // Nobody has to look at it until the lead time before the date.
      await this._parkUntilNeeded(card, familyKind, effectiveDate, out, { hint: { templateKey: child.key, title: c?.title || null } });
    }
    out.created.push({ ticketId: created.id, ref, key: child.key, title: child.title });
    // Their laptops become Pending Return in Assetron (22 Dec 2026). Not waited for: Assetron must never hold up the family.
    if (family.kind === 'offboarding' && child.key === 'laptop') {
      import('./assetronReturnService.js')
        .then((m) => m.default.startOffboarding({ ticketId: created.id, workspaceId: ws, personName: family.personName }))
        .catch((err) => logger.warn(`Laptop return for ${ref} not started: ${err.message}`));
    }
    return { id: created.id, ref };
  }

  async _adoptEarlyNh(family, parent, c, out) {
    const tz = await this._timeZone(parent.workspaceId);
    const candidates = await soft(() => prisma.ticket.findMany({
      where: { workspaceId: parent.workspaceId, subject: { startsWith: 'NH ' }, createdAt: { gte: new Date(Date.now() - 30 * 86400e3) }, id: { not: parent.id } },
      select: { id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true, description: true, descriptionText: true, status: true, createdAt: true, assignedTechId: true, requester: { select: { email: true } } },
      take: 50,
      orderBy: { id: 'desc' },
    }), []);
    for (const t of candidates) {
      const nc = this.classify(t, tz);
      if (!nc || nc.type !== 'nh_automation') continue;
      const sameId = c.employeeId && nc.employeeId && String(c.employeeId) === String(nc.employeeId);
      const sameName = !c.employeeId && nc.person && normalizePersonName(nc.person) === normalizePersonName(c.person);
      if (!sameId && !sameName) continue;
      if (await this._isTerminal(t.workspaceId, t.status)) continue;
      await this._linkNh(family.id, t, nc, { parentTicketId: parent.id, nhKind: nc.nhKind }, out);
    }
  }

  async _attachNotice(familyId, ticket, c, out, text) {
    const family = await prisma.hrLifecycleFamily.findUnique({ where: { id: familyId } });
    if (!family) throw new NotFoundError('Family not found');
    const parent = family.parentTicketId ? await this._loadTicket(family.parentTicketId, family.workspaceId) : null;
    if (parent && parent.id !== ticket.id) {
      await this._link(parent, ticket, out);
      await this._note(ticket, `<p><strong>Onboarding / Offboarding:</strong> ${esc(text)} Family parent: ${esc(ticketDisplayRef(parent))}.</p>`, out);
    }
    await soft(() => prisma.hrLifecycleFamilyMember.upsert({
      where: { familyId_ticketId: { familyId, ticketId: ticket.id } },
      create: { familyId, workspaceId: family.workspaceId, ticketId: ticket.id, role: 'notice', title: c?.label || 'HR notice' },
      update: {},
    }));
    const ids = Array.isArray(family.sourceTicketIds) ? family.sourceTicketIds : [];
    if (!ids.includes(ticket.id)) {
      await soft(() => prisma.hrLifecycleFamily.update({ where: { id: familyId }, data: { sourceTicketIds: [...ids, ticket.id] } }));
    }
    return { family, parent };
  }

  /**
   * What a re-sent notice changes against the family: the date (the family's
   * effective date) and, for a new hire, the notice fields compared with the
   * latest notice the family took in. [] = the same notice again.
   */
  async _noticeChanges(family, notice, c) {
    const changes = [];
    const was = dateOnly(family.effectiveDate);
    if (c.date && was && c.date !== was) {
      changes.push({ field: 'date', label: family.kind === 'offboarding' ? 'Last day' : 'Start date', from: fmtDay(was), to: fmtDay(c.date) });
    }
    if (family.kind === 'onboarding') {
      const ids = (Array.isArray(family.sourceTicketIds) ? family.sourceTicketIds : []).map(Number).filter((id) => id && id !== notice.id);
      const prevId = ids.length ? ids[ids.length - 1] : family.parentTicketId;
      const prev = prevId && prevId !== notice.id ? await this._loadTicket(prevId, family.workspaceId) : null;
      if (prev) {
        const a = noticeFieldMap(prev);
        const b = noticeFieldMap(notice);
        for (const [key, label] of CORRECTION_FIELDS) {
          const x = a.get(key);
          const y = b.get(key);
          if (key === 'AD Name') {
            // Review round 2: a placeholder (N/A, TBD, -, none) is no AD name; a first real
            // one is a correction, a real one going back to a placeholder is not.
            const was = usableAdName(x);
            const now = usableAdName(y);
            if (now && !sameText(was, now)) changes.push({ field: key, label, from: was || 'not given', to: now });
            continue;
          }
          if (x && y && !sameText(x, y)) changes.push({ field: key === 'Location' ? 'office' : key, label, from: x, to: y });
        }
      }
    } else if (c.office && family.office && !sameText(c.office, family.office)) {
      changes.push({ field: 'office', label: 'Office', from: family.office, to: c.office });
    }
    return changes;
  }

  /**
   * QA 10-27 #6: apply a corrected notice. Dates move (and the sleep follows),
   * TP-born children still showing the notice's facts get them refreshed, the
   * repeat notice is closed with a pointer to the family, and everybody who
   * owns a part of it is told what changed (Teams and e-mail).
   */
  async _applyCorrection(familyId, notice, c, plan, settings, tz, out) {
    // Owners as they are now: a moved child that goes back to sleep is released.
    const start = await prisma.hrLifecycleFamily.findUnique({ where: { id: familyId } });
    const before = start ? await this._familyTickets(start) : null;
    let family;
    if (plan.moves?.length) {
      await this._moveFamily(familyId, notice, c, plan, tz, out);
      family = await prisma.hrLifecycleFamily.findUnique({ where: { id: familyId } });
    } else {
      ({ family } = await this._attachNotice(familyId, notice, c, out, `HR sent a corrected notice: ${changesText(plan.changes)}. Every open ticket in the ${plan.familyKind} family was noted.`));
      const fam = await this._familyTickets(family);
      const html = `<p><strong>Onboarding / Offboarding:</strong> HR sent a corrected notice: ${esc(changesText(plan.changes))}. Notice ${esc(ticketDisplayRef(notice))}: “${esc(noticeQuote(notice))}”</p>`;
      if (fam.parent && !fam.parentTerminal) await this._note(fam.parent, html, out);
      for (const m of fam.members) if (!m.terminal && m.ticket.id !== notice.id) await this._note(m.ticket, html, out);
      if (plan.office) {
        await soft(() => prisma.hrLifecycleFamily.update({ where: { id: familyId }, data: { office: String(plan.office).slice(0, 120) } }));
      }
    }
    if (!family) return;
    const fam = await this._familyTickets(family);
    // The children's field list now reads from the corrected notice.
    if (plan.familyKind === 'onboarding') {
      const items = new Map((settings.templates.onboarding || []).map((i) => [i.key, i]));
      const intros = Object.values(CHILD_INTRO).concat(Object.values(OLD_CHILD_INTRO)).flatMap((v) => Object.values(v));
      const svc = await this._ticketService();
      for (const m of fam.members) {
        if (m.member.role !== 'child' || m.terminal || !this._isNative(m.ticket)) continue;
        const t = await this._loadTicket(m.ticket.id, family.workspaceId);
        if (!t || !intros.some((intro) => String(t.description || '').includes(esc(intro)))) continue;
        const description = childDescription({
          key: m.member.templateKey, title: m.member.title || items.get(m.member.templateKey)?.title || 'Child', familyKind: 'onboarding',
          c, effectiveDate: dateOnly(family.effectiveDate), notice,
        });
        await svc.updateTicketFields(t.id, family.workspaceId, { description }, HR_LIFECYCLE_ACTOR, { emitEvent: false })
          .catch((err) => out.warnings.push(`Details on ${ticketDisplayRef(t)} not refreshed: ${err.message}`));
      }
    }
    const parent = fam.parent || null;
    await this._closeRepeat(notice, out, parent);
    await this._alertCorrection(family, fam, notice, plan, settings, out, before);
  }

  /** A re-sent notice adds nothing the family does not hold: close it with a pointer, never leave it in a queue. */
  async _closeRepeat(notice, out, parent = null) {
    const t = await this._loadTicket(notice.id, notice.workspaceId);
    if (!t || await this._isTerminal(t.workspaceId, t.status)) return;
    const where = parent && parent.id !== t.id ? ` on ${esc(ticketDisplayRef(parent))}` : ' on its family parent';
    await this._note(t, `<p><strong>Onboarding / Offboarding:</strong> closed by Ticket Pulse. Everything in this notice is organised${where}.</p>`, out);
    if (t.parkedUntil) {
      const parks = await this._parkService();
      await parks.unpark(t.id, t.workspaceId, { reason: 'closed', reopen: false, note: 'A repeat HR notice, organised on its family' }, PARK_ACTOR)
        .catch((err) => out.warnings.push(`Unpark of ${ticketDisplayRef(t)} skipped: ${err.message}`));
    }
    await this._close(t, out);
  }

  /** Tell the family owner and everybody holding an open ticket of the family. Never throws. */
  async _alertCorrection(family, fam, notice, plan, settings, out, before = null) {
    try {
      const ids = new Set();
      if (settings.parentAssigneeTechId) ids.add(Number(settings.parentAssigneeTechId));
      for (const f of [before, fam].filter(Boolean)) {
        if (f.parent?.assignedTechId && !f.parentTerminal) ids.add(Number(f.parent.assignedTechId));
        for (const m of f.members) if (!m.terminal && m.member.role === 'child' && m.ticket.assignedTechId) ids.add(Number(m.ticket.assignedTechId));
      }
      if (!ids.size) return;
      const people = await prisma.technician.findMany({
        where: { workspaceId: family.workspaceId, id: { in: [...ids] }, isActive: true },
        select: { id: true, email: true },
        take: 20,
      });
      const emails = people.map((p) => p.email).filter(Boolean);
      if (!emails.length) return;
      const title = `HR corrected ${family.personName}'s ${plan.familyKind === 'onboarding' ? 'new-hire' : 'departure'} notice`;
      const lines = [
        `HR sent the notice again with different details, without saying so: ${changesText(plan.changes)}.`,
        plan.moves?.length
          ? `Ticket Pulse moved ${plan.moves.length} open ${plan.moves.length === 1 ? 'ticket' : 'tickets'} to match: ${plan.moves.map((m) => (m.holdForHr ? `${m.ref} still waits for HR (Phase II)` : `${m.ref} now due ${fmtDay(m.dueDate)}`)).join(', ')}.`
          : 'No due date changed; every open ticket has a note.',
        `The repeat notice ${ticketDisplayRef(notice)} was closed. If the earlier details were the right ones, ask HR and change the family back by hand.`,
      ];
      const ref = fam.parent ? ticketDisplayRef(fam.parent) : null;
      const { default: teams } = await import('./teamsNotificationService.js');
      await teams.sendWorkflowMessage({
        workspaceId: family.workspaceId, emails, title, body: lines.join('\n\n'),
        ticketId: fam.parent?.id || null, ticketRef: ref, includeTicketLink: Boolean(fam.parent), refKey: `hr-correction:${notice.id}`,
      }).catch((err) => out.warnings.push(`Teams alert not sent: ${err.message}`));
      const { sendTransactionalEmail } = await import('./transactionalEmailService.js');
      const { emailShell, escapeHtml } = await import('./approvalEmailTemplate.js');
      const { resolvePublicBaseUrl } = await import('../utils/publicBaseUrl.js');
      const { ticketLinkUrl } = await import('../utils/ticketLink.js');
      const link = fam.parent ? ticketLinkUrl(resolvePublicBaseUrl({ warn: () => {} }), fam.parent) : null;
      const cell = 'font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:21px;color:#0f172a;';
      const html = emailShell({
        workspaceName: null,
        bodyRows: [
          `<tr><td style="padding:0 0 12px;font-family:Segoe UI,Arial,sans-serif;font-size:18px;line-height:24px;font-weight:bold;color:#0f172a;">${escapeHtml(title)}</td></tr>`,
          ...lines.map((l) => `<tr><td style="padding:0 0 10px;${cell}">${escapeHtml(l)}</td></tr>`),
          ...(link ? [`<tr><td style="padding:4px 0 16px;${cell}"><a href="${escapeHtml(link)}" style="color:#2563eb;font-weight:bold;">Open ${escapeHtml(ref)}</a></td></tr>`] : []),
        ],
        footerHtml: '<span style="color:#64748b;">Sent by Comings &amp; Goings in Ticket Pulse.</span>',
        preheader: lines[0],
      });
      const text = [title, '', ...lines, ...(link ? ['', `Open ${ref}: ${link}`] : [])].join('\n');
      for (const to of emails) {
        await sendTransactionalEmail({ workspaceId: family.workspaceId, to, subject: title, html, text, label: 'hr correction alert' })
          .catch((err) => out.warnings.push(`E-mail alert to one owner not sent: ${err.message}`));
      }
      out.alerted = emails.length;
    } catch (err) {
      out.warnings.push(`Correction alert not sent: ${err.message}`);
    }
  }

  async _moveFamily(familyId, notice, c, plan, tz, out) {
    const { family } = await this._attachNotice(familyId, notice, c, out, `This change was applied to every open ticket in the ${plan.familyKind} family.`);
    const fam = await this._familyTickets(family);
    const quote = noticeQuote(notice);
    let what = plan.decision === 'office_changed' && !plan.moves.length
      ? `HR changed the office${plan.office ? ` to ${plan.office}` : ''}.`
      : `HR ${plan.fromDate ? `moved the date from ${fmtDay(plan.fromDate)}` : 'set the date'} to ${fmtDay(plan.toDate)}${plan.office ? ` (office: ${plan.office})` : ''}.`;
    if (plan.decision === 'hr_correction') what = `HR sent a corrected notice: ${changesText(plan.changes)}.`;
    const note = (extra = '') => `<p><strong>Onboarding / Offboarding:</strong> ${esc(what)}${extra} Notice ${esc(ticketDisplayRef(notice))}: “${esc(quote)}”</p>`;
    const moveBy = new Map((plan.moves || []).map((m) => [m.ticketId, m]));
    const memberBy = new Map(fam.members.map((m) => [m.ticket.id, m.member]));
    const touched = [];
    if (fam.parent && !fam.parentTerminal) touched.push(fam.parent);
    for (const m of fam.members) if (!m.terminal && m.ticket.id !== notice.id) touched.push(m.ticket);
    // QA 12-08 #2: on a departure, every owner is kept when the date moves,
    // unless they are away on the new date / the ticket's new due date, or the
    // new date is more than two weeks after the change (ownerOnDateMove).
    const owners = plan.familyKind === 'offboarding' && plan.toDate && moveBy.size
      ? await this._ownerContext(family, notice, c, plan, touched, moveBy, tz)
      : null;
    for (const t of touched) {
      const mv = moveBy.get(t.id);
      if (mv && !mv.holdForHr) await this._setDue(t, mv.dueDate, tz, out);
      const isChild = mv?.role === 'child';
      let decision = owners && mv && !mv.holdForHr
        ? ownerOnDateMove({ assigneeId: t.assignedTechId, changeDate: owners.changeDate, newDate: plan.toDate, dueDate: mv.dueDate, offDates: owners.off.get(Number(t.assignedTechId)) })
        : null;
      // A FreshService child cannot sleep without its owner here: a far date keeps it, with a by-hand note.
      if (isChild && decision?.action === 'reassign' && decision.why === 'far' && !this._isNative(t)) decision = { action: 'keep', fsFar: true };
      // QA 12-08 review: the combined account task's step list follows the date.
      if (isChild && memberBy.get(t.id)?.templateKey === ACCOUNT_KEY && plan.toDate) await this._refreshAccountSteps(family, t, plan.toDate, mv?.dueDate || null, tz, out);
      const before = { id: Number(t.assignedTechId) || null, name: t.assignedTech?.name || null };
      const handOut = isChild && decision?.action === 'reassign';
      // The park follows the date: asleep until the new lead time, or awake now when it has begun.
      // A kept owner stays on the ticket even when it goes back to sleep; a child handed out again
      // (the date is far) sleeps with no owner until its lead time, like a new one.
      const park = mv && plan.toDate && !mv.holdForHr
        ? await this._parkUntilNeeded(t, plan.familyKind, plan.toDate, out, {
          whenAwake: handOut && decision.why === 'far' ? 'always' : 'far',
          release: isChild && decision?.action !== 'keep',
        })
        : null;
      const ownerLine = decision && decision.action !== 'none'
        ? await this._applyOwnerRule(family, t, memberBy.get(t.id) || null, mv, decision, before, owners, out)
        : '';
      const sleep = park === 'woken' ? ' Woken: the work is due to start.' : (park ? ` Parked until ${fmtDay(t.wakeDate)}${isChild && !t.assignedTechId ? '; it is assigned when it wakes' : ''}.` : '');
      let dueText = mv?.dueDate ? ` Due date now ${fmtDay(mv.dueDate)}.` : '';
      if (mv?.holdForHr) {
        // A date somebody set once HR confirmed is theirs: the move never touches it.
        dueText = t.dueBy
          ? ` Phase II keeps the due date set on it (${fmtDay(localDate(t.dueBy, tz))}); the date move does not change it.`
          : ' Phase II still has no due date: it waits for HR to confirm the timing.';
      }
      await this._note(t, note(mv ? `${dueText}${sleep}${ownerLine ? ` ${ownerLine}` : ''}` : ''), out);
    }
    // One details key per ticket ("avoid:<ticketId>"), merged in one statement.
    if (out.avoid && Object.keys(out.avoid).length) await this._mergeDetails(family.id, out.avoid);
    await soft(() => prisma.hrLifecycleFamily.update({
      where: { id: family.id },
      data: {
        ...(plan.toDate ? { effectiveDate: new Date(`${plan.toDate}T00:00:00Z`) } : {}),
        ...(plan.office ? { office: String(plan.office).slice(0, 120) } : {}),
      },
    }));
  }

  /**
   * QA 12-08: family.details is written by one atomic statement per change, so
   * the sweep, a switch and a date move never overwrite each other's keys.
   * _mergeDetails sets top-level keys (jsonb ||). Returns true when a row changed. Never throws.
   */
  async _mergeDetails(familyId, patch) {
    const n = await soft(() => prisma.$executeRawUnsafe(
      'UPDATE hr_lifecycle_families SET details = COALESCE(details, \'{}\'::jsonb) || $2::text::jsonb, updated_at = NOW() WHERE id = $1::int',
      Number(familyId), JSON.stringify(patch),
    ), 0);
    return Number(n) > 0;
  }

  /**
   * Claim one top-level details key: set it to `value` only when it is unset,
   * or (mode 'lt') its current text sorts before `threshold` (an ISO date or
   * instant: a stale claim / an older stamp), or (mode 'ne') it differs from
   * `value`. One statement, so of two runs only one wins. Returns true when
   * this run won. A failed write counts as lost (nothing is done twice).
   */
  async _claimDetail(familyId, key, value, { mode = 'absent', threshold = null } = {}) {
    // Every parameter is cast: jsonb ->> has a text and an integer form.
    const cond = {
      absent: 'details->>($2::text) IS NULL',
      lt: '(details->>($2::text) IS NULL OR details->>($2::text) < $4::text)',
      ne: '(details->>($2::text) IS DISTINCT FROM $3::text)',
    }[mode];
    // Only the parameters the statement uses (Postgres cannot type an unused one).
    const params = [Number(familyId), String(key), String(value), ...(mode === 'lt' ? [String(threshold)] : [])];
    const n = await soft(() => prisma.$executeRawUnsafe(
      `UPDATE hr_lifecycle_families SET details = jsonb_set(COALESCE(details, '{}'::jsonb), ARRAY[$2::text], to_jsonb($3::text), true), updated_at = NOW() WHERE id = $1::int AND ${cond}`,
      ...params,
    ), 0);
    return Number(n) > 0;
  }

  /**
   * QA 12-08 review: the combined account task's description lists its two
   * steps with their dates; when the last day moves, ONLY that list is
   * written again — the exact <ol> block this service wrote. When it is not
   * there as written (an agent edited it, or the editor reshaped it), the
   * body is left alone. TP-born only.
   */
  async _refreshAccountSteps(family, t, lastDay, decommissionDue, tz, out) {
    if (!this._isNative(t)) return;
    const ws = family.workspaceId;
    const full = await this._loadTicket(t.id, ws);
    const body = String(full?.description || '');
    const ours = body.match(STEP_LIST_RE);
    if (!ours || body.match(new RegExp(STEP_LIST_RE.source, 'g')).length !== 1) return;
    const offs = family.details?.accountOffsets || { disable: 0, decommission: 0 };
    const calendar = await this._calendarFor(ws, 'offboarding');
    const disableDue = familyDueDate({
      kind: 'offboarding', role: 'child', offsetDays: offs.disable, date: lastDay, noticeDate: this._noticeDateOf(family, tz), calendar, floor: localDate(new Date(), tz),
    });
    const steps = accountSteps({ disableDue, disableOffsetDays: offs.disable, decommissionDue, decommissionOffsetDays: offs.decommission });
    const description = body.replace(STEP_LIST_RE, stepListHtml(steps));
    if (description === body) return;
    const svc = await this._ticketService();
    await svc.updateTicketFields(t.id, ws, { description }, HR_LIFECYCLE_ACTOR, { emitEvent: false })
      .catch((err) => out.warnings.push(`Steps on ${ticketDisplayRef(t)} not refreshed: ${err.message}`));
  }

  // ------------------------------------------------------------ owners on a date move (QA 12-08 #2)

  /** What the owner rule needs for one date move: the change day, who is off on the dates, the wording. Reads only. */
  async _ownerContext(family, notice, c, plan, touched, moveBy, tz) {
    const ids = [...new Set(touched.filter((t) => moveBy.has(t.id) && t.assignedTechId).map((t) => Number(t.assignedTechId)))];
    const dates = [...new Set([plan.toDate, ...[...moveBy.values()].map((m) => m.dueDate)].filter(Boolean))];
    return {
      changeDate: c?.noticeDate || localDate(notice?.createdAt || new Date(), tz),
      off: ids.length ? await assigneeAwayService.offOnDates(family.workspaceId, ids, dates) : new Map(),
      label: c?.type === 'contract_end_change' ? 'Contract end date' : 'Last day',
      from: plan.fromDate || null,
      to: plan.toDate,
      tz,
      settings: null,
    };
  }

  async _techName(workspaceId, id) {
    return (await this._technicians(workspaceId)).find((x) => Number(x.id) === Number(id))?.name || `technician ${id}`;
  }

  /**
   * The template row behind a family child. The combined account task reads the
   * Disable Account row (then Decommissioning Account); a Phase II task made
   * after the fact reads its own list, then the standard list's decommission
   * row. Any other key reads only its family's list, as before.
   */
  _templateItem(settings, family, key) {
    const lists = [settings?.templates?.[family?.template] || []];
    const account = key === ACCOUNT_KEY || (key === PHASE2_KEY && family?.details?.accountPlan === 'phase2');
    if (account && family?.template !== 'offboarding_standard') lists.push(settings?.templates?.offboarding_standard || []);
    const keys = key === ACCOUNT_KEY ? ['disable_account', PHASE2_KEY] : (account ? [PHASE2_KEY, 'disable_account'] : [key]);
    for (const k of keys) {
      for (const list of lists) {
        const item = list.find((i) => i.key === k);
        if (item) return item;
      }
    }
    return null;
  }

  /**
   * Apply ownerOnDateMove's decision to one moved ticket. Returns the line for
   * its note ("Contract end date moved from X to Y; kept …" / "…; reassigned
   * …") and records it in out.owners. `before` is the owner before the move
   * (the park step may already have released a child that went back to sleep).
   */
  async _applyOwnerRule(family, t, member, mv, decision, before, ctx, out) {
    const ws = family.workspaceId;
    const head = ctx.from ? `${ctx.label} moved from ${fmtDay(ctx.from)} to ${fmtDay(ctx.to)}` : `${ctx.label} moved to ${fmtDay(ctx.to)}`;
    const who = before.name || await this._techName(ws, before.id);
    const record = (action, extra = {}) => {
      out.owners = out.owners || [];
      out.owners.push({ ticketId: t.id, ref: ticketDisplayRef(t), role: mv.role, action, why: decision.why || null, from: before.id, ...extra });
    };
    if (decision.action === 'keep' && decision.fsFar) {
      record('kept', { why: 'far', freshservice: true });
      return `${head}; kept ${who}: the date is more than two weeks out, but this FreshService ticket cannot wait here without its owner. Reassign it by hand if ${who} will not be in then.`;
    }
    if (decision.action === 'keep') {
      record('kept');
      return `${head}; kept ${who}.`;
    }
    const because = decision.why === 'away' ? `${who} is away on ${fmtDay(decision.awayOn)}` : 'the date is more than two weeks out';
    const dates = [ctx.to, mv.dueDate].filter(Boolean);
    // QA 12-08 review: whoever picks this child later (its wake, the safety net) skips the away owner on those days.
    if (mv.role === 'child' && decision.why === 'away' && before.id) {
      out.avoid = { ...(out.avoid || {}), [`avoid:${t.id}`]: { techId: before.id, until: [...dates].sort().at(-1) } };
    }

    if (mv.role === 'parent') {
      // The parent is the coordinator's: a far date never hands it out (only its children).
      if (decision.why === 'far') {
        record('kept');
        return `${head}; kept ${who} (the parent stays with its owner; its child tickets are handed out again when they wake).`;
      }
      const target = await this._parentStandIn(family, before.id, dates, ctx);
      if (target) {
        await this._assign(t, target, out);
        if (Number(t.assignedTechId) === target) {
          const name = await this._techName(ws, target);
          record('reassigned', { to: target });
          return `${head}; reassigned to ${name} because ${because}.`;
        }
      }
      record('kept', { noOneElse: true });
      return `${head}; ${because}, but nobody else is set to take the parent — kept ${who}. Please reassign it by hand.`;
    }

    // A child that went back to sleep without its owner: whoever is here at its lead time gets it.
    if (!t.assignedTechId && t.parkedUntil) {
      record('released');
      return `${head}; reassigned because ${because}: it sleeps with no owner until ${fmtDay(t.wakeDate)} and is assigned then.`;
    }
    const r = await this._reassignChild(family, member, t, before.id, dates, ctx, out);
    if (r.action === 'assigned') {
      record('reassigned', { to: r.techId });
      return `${head}; reassigned to ${r.name} because ${because}.`;
    }
    if (r.action === 'ai') {
      record('reassigned', { to: null, ai: true });
      return `${head}; reassigned because ${because}: nobody else is set for this ticket, so AI routing picks the owner.`;
    }
    if (r.action === 'group') {
      record('reassigned', { to: null, group: true });
      return `${head}; reassigned because ${because}: handed back to its group, as this ticket is routed by group.`;
    }
    record('kept', { noOneElse: true });
    return `${head}; ${because}, but nobody else could take it — kept ${who}. Please reassign it by hand.`;
  }

  /** The Settings parent owner, when that is somebody else who is active and not away on these dates. */
  async _parentStandIn(family, oldId, dates, ctx) {
    const ws = family.workspaceId;
    ctx.settings = ctx.settings || await this.getSettings(ws, { withTechs: false });
    const target = Number(ctx.settings?.parentAssigneeTechId) || null;
    if (!target || target === Number(oldId)) return null;
    if (!(await this._activeIds(ws, [target])).length) return null;
    const off = await assigneeAwayService.offOnDates(ws, [target], dates);
    return off.get(target)?.size ? null : target;
  }

  /**
   * Hand a moved child to somebody else now: one of its template people (not
   * the old owner, nobody away on the dates; the least loaded), else — a
   * TP-born ticket — the path a child with no people of its own takes: its
   * group's queue when its row routes by group (as _settleChild), else the
   * normal AI routing. The away owner is written to the family's `avoid` list
   * (by _applyOwnerRule) so the wake and the safety net skip them too; the AI
   * pipeline takes no exclusion, so a pick of the same person there is
   * possible. Returns { action: 'assigned', techId, name } | { action: 'group' }
   * | { action: 'ai' } | { action: 'kept' }.
   */
  async _reassignChild(family, member, t, oldId, dates, ctx, out) {
    const ws = family.workspaceId;
    ctx.settings = ctx.settings || await this.getSettings(ws, { withTechs: false });
    const item = member ? this._templateItem(ctx.settings, family, member.templateKey) : null;
    let pool = (await this._activeIds(ws, item ? assigneeIds(item) : [])).filter((id) => id !== Number(oldId));
    if (pool.length) {
      const off = await assigneeAwayService.offOnDates(ws, pool, dates);
      pool = pool.filter((id) => !off.get(id)?.size);
    }
    if (pool.length) {
      const techId = await this._leastLoaded(ws, pool, ctx.tz, { kind: family.kind, keys: member?.templateKey ? [member.templateKey] : null });
      await this._assign(t, techId, out);
      if (Number(t.assignedTechId) === Number(techId)) return { action: 'assigned', techId, name: await this._techName(ws, techId) };
      return { action: 'kept' };
    }
    if (!this._isNative(t)) return { action: 'kept' };
    // _settleChild's order: the row's people, then its group, then AI routing.
    const byGroup = Boolean(item?.groupId);
    try {
      const svc = await this._ticketService();
      await svc.assignTicket(t.id, ws, null, HR_LIFECYCLE_ACTOR, { familyOwnerBypass: true });
      t.assignedTechId = null;
      if (byGroup) return { action: 'group' };
      await Promise.resolve().then(() => svc._startAiTriage(t.id, ws)).catch((err) => out.warnings.push(`AI routing not started for ${ticketDisplayRef(t)}: ${err.message}`));
    } catch (err) {
      out.warnings.push(`Handing ${ticketDisplayRef(t)} on failed: ${err.message}`);
      return { action: 'kept' };
    }
    // The safety net (assignDue) waits an hour after this before it picks an owner itself.
    await this._record(ws, {
      ticket: t, c: null, plan: { decision: 'assign_due', familyId: family.id, noticeType: 'manual' }, mode: 'live', outcome: 'done', familyId: family.id,
      summary: `${family.personName}: ${member?.title || 'ticket'} — the owner cannot keep it after the date moved; sent to AI routing`,
      details: { techId: null, key: member?.templateKey || null, person: family.personName, warnings: [] },
    });
    return { action: 'ai' };
  }

  async _cancelFamily(familyId, notice, c, plan, out) {
    const { family } = await this._attachNotice(familyId, notice, c, out, `The ${plan.familyKind} was cancelled; the family's open tickets were closed.`);
    const fam = await this._familyTickets(family);
    const quote = noticeQuote(notice);
    const html = `<p><strong>Onboarding / Offboarding — cancelled.</strong> HR: “${esc(quote)}” (notice ${esc(ticketDisplayRef(notice))}). Closed by Ticket Pulse.</p>`;
    // Children first: the parent cannot close while a child is open.
    for (const m of fam.members) {
      if (m.terminal || m.ticket.id === notice.id) continue;
      if (m.member.role === 'child') {
        await this._note(m.ticket, html, out);
        // They are staying, so they keep their laptop (otherwise the open return would hold the ticket open).
        await import('./assetronReturnService.js').then((s) => s.default.cancelForTicket(m.ticket.id, `${family.personName} is staying`))
          .catch((err) => out.warnings.push(`The laptop return on ${ticketDisplayRef(m.ticket)} was not cancelled: ${err.message}`));
        await this._close(m.ticket, out);
      } else if (m.member.role === 'linked') {
        await this._note(m.ticket, `<p><strong>Onboarding / Offboarding — cancelled.</strong> HR: “${esc(quote)}”. This linked ticket was left open for its owner.</p>`, out);
      }
    }
    if (fam.parent && !fam.parentTerminal) {
      await this._note(fam.parent, html, out);
      await this._close(fam.parent, out);
    }
    await prisma.hrLifecycleFamily.update({ where: { id: family.id }, data: { status: 'cancelled', closedAt: new Date() } });
  }

  async _linkNh(familyId, nh, c, plan, out) {
    const family = await prisma.hrLifecycleFamily.findUnique({ where: { id: familyId } });
    if (!family) throw new NotFoundError('Family not found');
    const parent = await this._loadTicket(plan.parentTicketId || family.parentTicketId, family.workspaceId);
    if (!parent) throw new NotFoundError('The family parent ticket is gone');
    await this._link(parent, nh, out);
    await prisma.hrLifecycleFamilyMember.upsert({
      where: { familyId_ticketId: { familyId, ticketId: nh.id } },
      create: { familyId, workspaceId: family.workspaceId, ticketId: nh.id, role: 'linked', templateKey: `nh_${c.nhKind || 'ticket'}`, title: `NH ${c.nhKind === 'workstation' ? 'Workstation' : 'Laptop'} (automation)` },
      update: {},
    });
    const childKey = NH_CHILD_KEY;
    const nhLabel = `NH ${c.nhKind === 'workstation' ? 'Workstation' : 'Laptop'}`;
    // Stop-gap (9 Oct 2026) while the account script still files NH tickets:
    // when the family already has that child, the NH ticket is the same work
    // twice. Pair the two with a note each way and close the NH ticket before
    // it is routed to a second person. Never quote the NH body: it can carry
    // the initial password — the notes only point at the ticket.
    const fam = await this._familyTickets(family);
    const twin = (fam.members || []).find((m) => m.member.role === 'child' && m.member.templateKey === childKey && m.ticket.id !== nh.id) || null;
    const childTitle = (fam.members || []).find((m) => m.member.role === 'child' && m.member.templateKey === childKey)?.member.title || 'Laptop and Workstation Setup';
    // Somebody already holds the NH ticket: leave it to them, link only.
    if (twin && !nh.assignedTechId && !(await this._isTerminal(nh.workspaceId, nh.status))) {
      const owner = twin.ticket.assignedTech?.name || null;
      await this._note(nh, `<p><strong>Onboarding:</strong> this is the same work as ${esc(ticketDisplayRef(twin.ticket))} (${esc(childTitle)}) in the onboarding of ${esc(family.personName)} (parent ${esc(ticketDisplayRef(parent))})${owner ? `, which ${esc(owner)} has` : ''}. Closed as a duplicate — the account details stay on this ticket.</p>`, out);
      await this._note(twin.ticket, `<p><strong>Onboarding:</strong> the account script filed ${esc(ticketDisplayRef(nh))} (${esc(nhLabel)}) for the same work. It was closed as a duplicate; the account details for ${esc(family.personName)} are on that ticket.</p>`, out);
      const closed = await this._close(nh, out);
      out.paired = { nhTicketId: nh.id, childTicketId: twin.ticket.id, closed };
      if (closed) plan.summary = `${family.personName}: ${nhLabel} ticket closed as a duplicate of ${ticketDisplayRef(twin.ticket)} and linked to the onboarding family`;
      return;
    }
    await this._note(nh, `<p><strong>Onboarding:</strong> part of the onboarding of ${esc(family.personName)} (parent ${esc(ticketDisplayRef(parent))}). The ${esc(childTitle)} child ticket there covers this work — no duplicate child was created.</p>`, out);
    await this._note(parent, `<p><strong>Onboarding:</strong> the automation's ${esc(ticketDisplayRef(nh))} (${esc(nhLabel)}) was linked to this family.</p>`, out);
  }

  async _handleNotice(ticket, c, plan, tz, out) {
    const n = plan.notice;
    await this._assign(ticket, n.assigneeTechId, out);
    if (n.dueDate && n.dueDate >= (c.noticeDate || '')) await this._setDue(ticket, n.dueDate, tz, out);
    let parked = null;
    let notParked = null;
    if (n.park && n.dueDate && !ticket.parkedUntil) {
      try {
        const parks = await this._parkService();
        if (n.returnPark) {
          // QA 11-09 #1: a leave under way waits for the return, 08:00 workspace time.
          await parks.park(ticket.id, ticket.workspaceId, { kind: 'until_date', until: n.returnPark.until, reason: n.returnPark.reason }, PARK_ACTOR, { source: n.returnPark.source || 'suggested_hr' });
          parked = localDate(n.returnPark.until, tz);
        } else {
          const s = await parks.hrSuggestion(ticket.id, ticket.workspaceId);
          if (s?.usable) {
            await parks.park(ticket.id, ticket.workspaceId, { kind: 'until_date', until: s.until, reason: s.reason }, PARK_ACTOR, { source: 'suggested_hr' });
            parked = s.wakeDate;
          } else {
            notParked = s ? `its lead time (${fmtDay(s.wakeDate)}) is past or more than six months away` : 'the notice has no clear date';
          }
        }
      } catch (err) {
        notParked = err.message;
        out.warnings.push(`Park skipped: ${err.message}`);
      }
    }
    // The summary never claims a park that did not happen.
    if (notParked) {
      plan.summary = `${String(plan.summary).replace(/, parked until .*$/, '')} (not parked: ${notParked})`;
      if (!out.warnings.some((w) => w.startsWith('Park skipped'))) out.warnings.push(`Not parked: ${notParked}`);
    }
    const tail = parked && !/parked until/.test(plan.summary) ? ` — parked until ${esc(fmtDay(parked))}` : '';
    await this._note(ticket, `<p><strong>Onboarding / Offboarding:</strong> ${esc(plan.summary)}${tail}.</p>`, out);
  }

  /**
   * QA 11-09 #1 — HR changed the return of a leave IT already holds: the
   * held ticket follows the new return (re-parked 08:00 that day, workspace
   * time, same park source; woken when the return has come), both tickets get
   * a note, and this notice is closed as merged into it. Returns false when
   * nothing could be done (the notice then stays open for a person).
   */
  async _mergeLeave(notice, c, plan, tz, out) {
    const ws = notice.workspaceId;
    const m = await this._loadTicket(plan.matched?.ticketId, ws);
    const person = c?.person || 'this person';
    const nref = ticketDisplayRef(notice);
    if (!m || await this._isTerminal(ws, m.status)) {
      out.warnings.push(`The leave ticket ${plan.matched?.ref || ''} is gone or closed: nothing merged`);
      plan.summary = `${person}: leave change — the matched ticket ${plan.matched?.ref || ''} is gone or closed; left for a person`;
      await this._note(notice, `<p><strong>Leave:</strong> ${esc(plan.summary)}.</p>`, out);
      return false;
    }
    const ref = ticketDisplayRef(m);
    const parks = await this._parkService();
    let action = '';
    if (plan.decision !== 'leave_repeat') {
      if (plan.repark) {
        try {
          await parks.park(m.id, ws, { kind: 'until_date', until: plan.repark.until, reason: plan.repark.reason }, PARK_ACTOR, { source: plan.repark.source || 'suggested_hr' });
          m.parkedUntil = new Date(plan.repark.until);
          action = plan.repark.capped
            ? ` Parked until ${fmtDay(localDate(plan.repark.until, tz))} (as long as a park holds); it is parked again when it wakes.`
            : ` Parked until ${fmtDay(plan.toReturn)}.`;
        } catch (err) {
          out.warnings.push(`Re-park of ${ref} failed: ${err.message}`);
          plan.summary = `${person}: return moved to ${fmtDay(plan.toReturn)} — re-parking ${ref} failed (${err.message}); left for a person`;
          await this._note(notice, `<p><strong>Leave:</strong> ${esc(plan.summary)}. ${esc(ref)} still waits for the old return${plan.fromReturn ? ` (${esc(fmtDay(plan.fromReturn))})` : ''}.</p>`, out);
          return false;
        }
      } else if (plan.wake && m.parkedUntil) {
        await parks.unpark(m.id, ws, { reason: 'unparked', reopen: true, note: `HR moved the return to ${fmtDay(plan.toReturn)}` }, PARK_ACTOR)
          .then(() => { m.parkedUntil = null; action = ' Woken: the return has come.'; })
          .catch((err) => out.warnings.push(`Waking ${ref} failed: ${err.message}`));
      }
      if (plan.moveDue) await this._setDue(m, plan.moveDue, tz, out);
    }
    const change = plan.decision === 'leave_repeat'
      ? `HR sent ${person}'s leave again with the same return date (${fmtDay(plan.toReturn)}).`
      : `HR changed ${person}'s return date${plan.fromReturn ? ` from ${fmtDay(plan.fromReturn)}` : ''} to ${fmtDay(plan.toReturn)}.`;
    await this._note(m, `<p><strong>Leave:</strong> ${esc(change)}${esc(action)}${plan.moveDue ? ` Due date now ${esc(fmtDay(plan.moveDue))}.` : ''} Change notice ${esc(nref)}: “${esc(noticeQuote(notice))}”</p>`, out);
    await this._link(m, notice, out);
    await this._note(notice, `<p><strong>Leave:</strong> ${esc(change)} Merged into ${esc(ref)}, which holds this leave; closed by Ticket Pulse.</p>`, out);
    if (notice.parkedUntil) {
      await parks.unpark(notice.id, ws, { reason: 'closed', reopen: false, note: `Merged into ${ref}` }, PARK_ACTOR)
        .catch((err) => out.warnings.push(`Unpark of ${nref} skipped: ${err.message}`));
    }
    await this._close(notice, out, { resolutionReason: 'duplicate', resolutionNote: `Merged into ${ref} (HR leave change: return ${fmtDay(plan.toReturn)})` });
    out.leave = { matchedTicketId: m.id, matchedRef: ref, fromReturn: plan.fromReturn || null, toReturn: plan.toReturn || null, reparkedUntil: plan.decision !== 'leave_repeat' && plan.repark ? plan.repark.until : null, woken: Boolean(plan.wake && !m.parkedUntil) };
    return true;
  }

  // ------------------------------------------------------------ reassign by office

  /**
   * Apply the office lists to an open onboarding family: its open children
   * held by somebody outside the office's list move to one person on it (a
   * list member who already holds one of them, else the next in turn).
   */
  async rerouteFamily(familyId, workspaceId, actor = null) {
    const ws = Number(workspaceId);
    const family = await soft(() => prisma.hrLifecycleFamily.findFirst({ where: { id: Number(familyId), workspaceId: ws } }));
    if (!family) throw new NotFoundError('Family not found');
    if (family.kind !== 'onboarding') throw new ValidationError('Only a new hire is assigned by office');
    if (family.status !== 'open') throw new ConflictError('This family is no longer open');
    const settings = await this.getSettings(ws);
    const tz = await this._timeZone(ws);
    const fam = await this._familyTickets(family);
    const open = fam.members.filter((m) => m.member.role === 'child' && !m.terminal);
    const pick = await this._pickForOffice(ws, settings, family.office, tz, { prefer: open.map((m) => m.ticket.assignedTechId).filter(Boolean), balance: true });
    if (!pick.techId) throw new ConflictError(`No people are listed for ${pick.label}`);
    const techs = await this._technicians(ws);
    const name = techs.find((t) => t.id === pick.techId)?.name || `technician ${pick.techId}`;
    const who = actor?.name || actor?.email || 'an admin';
    const out = { warnings: [], created: [] };
    const moved = [];
    for (const m of open) {
      const owner = Number(m.ticket.assignedTechId) || null;
      if (owner && pick.ids.includes(owner)) continue; // already with the office's people
      const before = out.warnings.length;
      await this._assign(m.ticket, pick.techId, out);
      if (out.warnings.length > before) continue;
      moved.push({ ticketId: m.ticket.id, ref: ticketDisplayRef(m.ticket), title: m.member.title, from: m.ticket.assignedTech?.name || null });
      await this._note(m.ticket, `<p><strong>Onboarding:</strong> assigned to ${esc(name)} by office (${esc(pick.label)}), by ${esc(who)}.</p>`, out);
    }
    await this._record(ws, {
      ticket: fam.parent,
      c: null,
      plan: { decision: 'reroute_office', familyId: family.id, noticeType: 'manual' },
      mode: 'manual',
      outcome: moved.length || !out.warnings.length ? 'done' : 'failed',
      familyId: family.id,
      summary: `${family.personName}: ${moved.length} ${moved.length === 1 ? 'ticket' : 'tickets'} assigned to ${name} by office (${pick.label})`,
      details: { moved, techId: pick.techId, warnings: out.warnings, person: family.personName },
      actor: actor?.email || who,
    });
    return { familyId: family.id, assignee: { id: pick.techId, name }, office: pick.label, moved, warnings: out.warnings };
  }

  // ------------------------------------------------------------ awake = somebody's

  /** ticketParkService calls this when a ticket wakes or is unparked. Never throws. */
  async onTicketAwake(ticketId, workspaceId, { reason = 'woke' } = {}) {
    try {
      if (!isAvailable(workspaceId)) return null;
      const member = await soft(() => prisma.hrLifecycleFamilyMember.findFirst({ where: { ticketId: Number(ticketId), workspaceId: Number(workspaceId), role: 'child' }, orderBy: { id: 'desc' } }));
      if (!member) return null;
      const family = await soft(() => prisma.hrLifecycleFamily.findFirst({ where: { id: member.familyId, workspaceId: Number(workspaceId) } }));
      if (!family || family.status !== 'open') return null;
      return await this._settleChild(family, member, { bySystem: reason === 'woke' });
    } catch (err) {
      logger.warn(`HR lifecycle: awake step for ticket ${ticketId} failed: ${err.message}`);
      return null;
    }
  }

  /**
   * One awake child of an open family: its due date back on the family date
   * (a wake pushes a TP-born due date by the time parked), another park when
   * its own park ran out before the lead time, otherwise an owner by the
   * rules as they stand now: the child's own people, the office team (one
   * person per new hire), or the normal AI routing.
   */
  async _settleChild(family, member, { bySystem = false, settings = null } = {}) {
    const ws = family.workspaceId;
    const t = await this._loadTicket(member.ticketId, ws);
    if (!t || t.parkedUntil || await this._isTerminal(ws, t.status)) return null;
    const tz = await this._timeZone(ws);
    const out = { warnings: [], created: [] };
    const date = dateOnly(family.effectiveDate);
    // QA 12-08 #1: Phase II after the fact has no date of its own (it waits for HR).
    if (date && this._isNative(t) && !this._waitsForHr(family, member)) {
      // QA 11-05 #6: the family's own rule (after the fact: business days after
      // the notice), never earlier than the day after the ticket was made.
      const calendar = await this._calendarFor(ws, family.kind);
      const due = this._memberDue(family, {
        role: 'child', offsetDays: member.dueOffsetDays || 0, date, settings, calendar, tz,
        floor: t.createdAt ? localDate(t.createdAt, tz) : null,
      });
      await this._setDue(t, due, tz, out);
    }
    if (date && bySystem && !family.afterTheFact) {
      const again = await this._parkUntilNeeded(t, family.kind, date, out, { release: true });
      if (again && again !== 'woken') return { ticketId: t.id, action: 'parked_again' };
    }
    if (t.assignedTechId) return { ticketId: t.id, action: 'kept' };

    const cfg = settings || await this.getSettings(ws);
    const item = this._templateItem(cfg, family, member.templateKey);
    // QA 12-08 review: an owner taken off this ticket because they are away on
    // the family's dates is never given it back before those dates have passed.
    const avoid = family.details?.[`avoid:${t.id}`];
    const skip = avoid && avoid.until && avoid.until >= localDate(new Date(), tz) ? Number(avoid.techId) : null;
    const own = (item ? assigneeIds(item) : []).filter((id) => id !== skip);
    let techId = null;
    let why = null;
    if (own.length) {
      techId = await this._leastLoaded(ws, own, tz, { kind: family.kind, keys: [member.templateKey] });
      why = own.length > 1 ? 'their turn' : 'the default for this ticket';
    } else if (item?.groupId) {
      return { ticketId: t.id, action: 'group' };
    } else if (family.kind === 'onboarding') {
      const fam = await this._familyTickets(family);
      const prefer = fam.members.filter((m) => m.member.role === 'child' && !m.terminal && m.ticket.id !== t.id).map((m) => m.ticket.assignedTechId).filter(Boolean);
      const pick = await this._pickForOffice(ws, cfg, family.office, tz, { prefer, balance: true });
      techId = pick.techId;
      why = `office: ${pick.label}`;
    }
    if (!techId) {
      // No people rule for this ticket: the normal AI routing decides now.
      if (this._isNative(t)) {
        const svc = await this._ticketService();
        await Promise.resolve().then(() => svc._startAiTriage(t.id, ws)).catch((err) => out.warnings.push(`AI routing not started: ${err.message}`));
      }
      await this._record(ws, { ticket: t, c: null, plan: { decision: 'assign_due', familyId: family.id, noticeType: 'manual' }, mode: 'live', outcome: 'done', familyId: family.id, summary: `${family.personName}: ${member.title || 'ticket'} is due to start — sent to AI routing`, details: { techId: null, key: member.templateKey, warnings: out.warnings, person: family.personName } });
      return { ticketId: t.id, action: 'ai' };
    }
    await this._assign(t, techId, out);
    const name = (await this._technicians(ws)).find((x) => x.id === techId)?.name || `technician ${techId}`;
    if (Number(t.assignedTechId) === Number(techId)) {
      await this._note(t, `<p><strong>${family.kind === 'onboarding' ? 'Onboarding' : 'Offboarding'}:</strong> the work is due to start — assigned to ${esc(name)} (${esc(why)}).</p>`, out);
    }
    await this._record(ws, {
      ticket: t, c: null, plan: { decision: 'assign_due', familyId: family.id, noticeType: 'manual' }, mode: 'live',
      outcome: Number(t.assignedTechId) === Number(techId) ? 'done' : 'failed', familyId: family.id,
      summary: `${family.personName}: ${member.title || 'ticket'} is due to start — assigned to ${name} (${why})`,
      details: { techId, key: member.templateKey, warnings: out.warnings, person: family.personName },
    });
    return { ticketId: t.id, action: 'assigned', techId };
  }

  /**
   * Safety net (park sweep, every few minutes): any awake child of an open
   * family that has no owner gets one. Covers a missed wake, a manual unpark
   * and a failed first attempt. Returns how many tickets it settled.
   */
  async assignDue() {
    let n = 0;
    for (const ws of availableWorkspaceIds()) {
      if ((await this.getMode(ws)) !== 'live') continue;
      const families = await soft(() => prisma.hrLifecycleFamily.findMany({ where: { workspaceId: ws, status: 'open' }, orderBy: { id: 'asc' }, take: 200 }), []) || [];
      if (!families.length) continue;
      const members = await soft(() => prisma.hrLifecycleFamilyMember.findMany({ where: { workspaceId: ws, role: 'child', familyId: { in: families.map((f) => f.id) } }, orderBy: { id: 'asc' }, take: 1500 }), []) || [];
      if (!members.length) continue;
      const idle = await soft(() => prisma.ticket.findMany({
        where: { id: { in: members.map((m) => m.ticketId) }, workspaceId: ws, assignedTechId: null, parkedUntil: null, createdAt: { lt: new Date(Date.now() - 3 * 60e3) } },
        select: { id: true, status: true },
        take: 200,
      }), []) || [];
      if (!idle.length) continue;
      const settings = await this.getSettings(ws);
      const famById = new Map(families.map((f) => [f.id, f]));
      for (const t of idle) {
        if (await this._isTerminal(ws, t.status)) continue;
        const member = members.find((m) => m.ticketId === t.id);
        const family = famById.get(member.familyId);
        // A ticket already sent to AI routing is not sent again within the hour.
        const asked = await soft(() => prisma.hrLifecycleEvent.findFirst({ where: { workspaceId: ws, ticketId: t.id, decision: 'assign_due', createdAt: { gte: new Date(Date.now() - 3600e3) } }, select: { id: true } }));
        if (asked) continue;
        const r = await this._settleChild(family, member, { settings }).catch((err) => { logger.warn(`HR lifecycle: assigning ticket ${t.id} failed: ${err.message}`); return null; });
        if (r && ['assigned', 'ai', 'parked_again'].includes(r.action)) n += 1;
      }
    }
    return n;
  }

  // ------------------------------------------------------------ account work on the clock (QA 12-08)

  /**
   * Started by the park sweep (every ~10 minutes) without holding it up: its
   * own lock, its own error handling. Live workspaces only, open offboarding
   * families made under QA 12-08 (details.accountPlan), newest first:
   *  1. a switch to after the fact that stopped half-way is finished
   *     (_finishSwitch), with a note on the parent and an event;
   *  2. combined task, from its disable day: one note "Step 1 today: disable
   *     the account. Step 2 (decommission) on <date>." (again if the date moves);
   *  3. combined task closed BEFORE its decommission date (judged once, when
   *     first seen closed): a dated Phase II child (same owner, due the
   *     decommission date) carries on — never when the parent is closed;
   *  4. Phase II waiting for HR with no due date: a reminder note every 7 days.
   * Every note is posted only after its stamp was claimed in one statement
   * (_claimDetail), so two runs never post it twice. The parent's due date is
   * never moved (QA 12-08 review: its creation / switch note says it waits).
   * Never throws. Returns counts.
   */
  async accountSweep({ now = new Date() } = {}) {
    const done = { finished: 0, stepNotes: 0, phase2: 0, reminders: 0 };
    if (this._accountSweeping) return done;
    this._accountSweeping = true;
    try {
      for (const ws of availableWorkspaceIds()) {
        try {
          if ((await this.getMode(ws)) !== 'live') continue;
          const families = (await soft(() => prisma.hrLifecycleFamily.findMany({
            where: { workspaceId: ws, kind: 'offboarding', status: 'open' }, orderBy: { id: 'desc' }, take: 300,
          }), []) || []).filter((f) => ['combined', 'phase2'].includes(f.details?.accountPlan));
          if (!families.length) continue;
          const tz = await this._timeZone(ws);
          const ctx = { today: localDate(now, tz), tz, now, settings: null, calendar: await this._calendarFor(ws, 'offboarding') };
          ctx.cfg = async () => (ctx.settings = ctx.settings || await this.getSettings(ws, { withTechs: false }));
          for (const family of families) {
            const out = { warnings: [], created: [] };
            try {
              if (family.details.accountPlan === 'combined' && family.afterTheFact) await this._sweepSwitch(family, ctx, out, done);
              else if (family.details.accountPlan === 'combined') await this._sweepCombined(family, ctx, out, done);
              else await this._sweepPhase2(family, ctx, out, done);
            } catch (err) {
              out.warnings.push(err.message);
            }
            if (out.warnings.length) logger.warn(`HR lifecycle account sweep, family ${family.id}: ${out.warnings.join('; ')}`);
          }
        } catch (err) {
          logger.warn(`HR lifecycle account sweep ws ${ws} failed: ${err.message}`);
        }
      }
    } finally {
      this._accountSweeping = false;
    }
    return done;
  }

  /** accountSweep 1: finish a switch that stopped half-way; when it completes, say so on the parent and in the log. */
  async _sweepSwitch(family, ctx, out, done) {
    const r = await this._finishSwitch(family, await ctx.cfg(), out);
    if (r.pending) return;
    done.finished += 1;
    const fam = await this._familyTickets(family);
    if (fam.parent) await this._note(fam.parent, this._switchNote('Ticket Pulse (finishing the switch)', r.closed, r), out);
    await this._record(family.workspaceId, {
      ticket: fam.parent, c: null, plan: { decision: 'switch_after_the_fact', familyId: family.id, noticeType: 'manual' },
      mode: 'manual', outcome: 'done', familyId: family.id,
      summary: `${family.personName}: the switch to after the fact was finished by Ticket Pulse${r.phase2 ? `; ${r.phase2.ref} Phase II created, waiting for HR` : ''}${r.held ? `; ${r.held.ref} now waits for HR` : ''}`,
      details: { closed: r.closed, ...(r.phase2 ? { created: [r.phase2] } : {}), ...(r.held ? { held: r.held } : {}), warnings: out.warnings, person: family.personName, finishedBy: 'account sweep' },
    });
  }

  /** accountSweep 2 + 3 for one family with a combined account task. */
  async _sweepCombined(family, ctx, out, done) {
    const ws = family.workspaceId;
    const lastDay = dateOnly(family.effectiveDate);
    if (!lastDay) return;
    const fam = await this._familyTickets(family);
    const acct = fam.members.find((m) => m.member.role === 'child' && m.member.templateKey === ACCOUNT_KEY);
    if (!acct) return;
    const offs = family.details.accountOffsets || { disable: 0, decommission: 0 };
    const disableDay = addDays(lastDay, offs.disable);
    // The task's real decommission date: its own due date (it carries the decommission), else the family rule.
    const decomDay = acct.ticket.dueBy
      ? localDate(acct.ticket.dueBy, ctx.tz)
      : familyDueDate({ kind: 'offboarding', role: 'child', offsetDays: offs.decommission, date: lastDay, noticeDate: this._noticeDateOf(family, ctx.tz), calendar: ctx.calendar });

    if (!acct.terminal) {
      if (ctx.today < disableDay || ctx.today > decomDay) return;
      if (!(await this._claimDetail(family.id, `stepNoted:${acct.ticket.id}`, lastDay, { mode: 'ne' }))) return;
      const when = ctx.today === disableDay ? 'Step 1 today' : `Step 1 (due ${fmtDay(disableDay)})`;
      await this._note(acct.ticket, `<p><strong>Offboarding — account:</strong> ${esc(when)}: disable the account. Step 2 (decommission) on ${esc(fmtDay(decomDay))}.</p>`, out);
      done.stepNotes += 1;
      return;
    }
    if (['Deleted', 'Spam'].includes(acct.ticket.status)) return;
    // Closed: judged ONCE, the first time it is seen closed (a reopen and re-close never re-judges).
    const key = `closedVerdict:${acct.ticket.id}`;
    let verdict = family.details[key] || null;
    if (!verdict) {
      const merged = await soft(() => prisma.ticketLink.findFirst({ where: { ticketId: acct.ticket.id, kind: 'merged_into' }, select: { id: true } }));
      const row = await soft(() => prisma.ticket.findFirst({ where: { id: acct.ticket.id, workspaceId: ws }, select: { closedAt: true, resolvedAt: true } }));
      const at = [row?.resolvedAt, row?.closedAt].filter(Boolean).map((d) => new Date(d)).sort((a, b) => a - b)[0] || ctx.now;
      const closedOn = localDate(at, ctx.tz);
      verdict = merged ? 'merged' : (closedOn >= decomDay ? 'done' : `early:${closedOn}`);
      if (!(await this._claimDetail(family.id, key, verdict))) return; // judged by another run: next pass reads it
    }
    if (!verdict.startsWith('early')) return;
    if (!fam.parent || fam.parentTerminal) return; // the family is closing: no new ticket
    if (fam.members.some((m) => m.member.role === 'child' && m.member.templateKey === PHASE2_KEY)) return;
    const closedOn = verdict.slice('early:'.length) || ctx.today;
    const r = await this._withPhase2Claim(family, out, async (fresh) => {
      if (fresh.members.some((m) => m.member.role === 'child' && m.member.templateKey === PHASE2_KEY)) return 'exists';
      return this._addDatedPhase2(family, acct, { lastDay, decomDay, offs, closedOn, fam: fresh }, ctx, out);
    });
    if (r.status === 'done' && r.result && typeof r.result === 'object') done.phase2 += 1;
  }

  /** accountSweep 3: the dated Phase II child after an early close. Returns { ticketId, ref } or null (failed). */
  async _addDatedPhase2(family, acct, { lastDay, decomDay, offs, closedOn, fam }, ctx, out) {
    const ws = family.workspaceId;
    try {
      const notice = family.parentTicketId ? await this._loadTicket(family.parentTicketId, ws) : null;
      if (!notice) throw new Error('the parent ticket is gone');
      const read = this.classify(notice, ctx.tz) || {};
      const c = { ...read, person: read.person || family.personName, office: read.office || family.office };
      const item = this._templateItem(await ctx.cfg(), family, PHASE2_KEY) || {};
      const due = decomDay > ctx.today ? decomDay : businessCalendarService.nextBusinessDate(ctx.today, ctx.calendar);
      const child = {
        key: PHASE2_KEY, title: PHASE2_TITLE, dueOffsetDays: offs.decommission, dueDate: due,
        assigneeTechId: acct.ticket.assignedTechId || null,
        groupId: item.groupId || null, categoryId: item.categoryId || null, subcategoryId: item.categoryId ? item.subcategoryId || null : null,
        subject: `Child Ticket - ${PHASE2_TITLE} — ${c.person} - ${notice.subject}`.slice(0, 500),
      };
      const made = await this._makeChild(family, notice, c, child, { familyKind: 'offboarding', effectiveDate: lastDay, afterTheFact: false, tz: ctx.tz, reuseOrphan: true }, out);
      const ref = ticketDisplayRef(acct.ticket);
      await this._note({ id: made.id, workspaceId: ws, origin: 'ticketpulse' }, `<p><strong>Offboarding — Phase II:</strong> step 1 (disable the account) was closed on ${esc(fmtDay(closedOn))} in ${esc(ref)}. This ticket is step 2: decommission the account, due ${esc(fmtDay(due))}.</p>`, out);
      await this._note(acct.ticket, `<p><strong>Offboarding — account:</strong> closed before the decommission date (${esc(fmtDay(decomDay))}), so step 2 carries on in ${esc(made.ref)}, due ${esc(fmtDay(due))}.</p>`, out);
      if (fam.parent && !fam.parentTerminal) await this._note(fam.parent, `<p><strong>Offboarding — account:</strong> ${esc(ref)} was closed after step 1; Phase II (decommission) carries on in ${esc(made.ref)}, due ${esc(fmtDay(due))}.</p>`, out);
      return { ticketId: made.id, ref: made.ref };
    } catch (err) {
      out.warnings.push(`Phase II not created: ${err.message}`);
      return null;
    }
  }

  /** accountSweep 4: a reminder every 7 days on a Phase II that still has no due date. */
  async _sweepPhase2(family, ctx, out, done) {
    const fam = await this._familyTickets(family);
    for (const m of fam.members) {
      if (m.member.role !== 'child' || m.member.templateKey !== PHASE2_KEY || m.terminal || m.ticket.dueBy) continue;
      const key = `phase2Reminded:${m.ticket.id}`;
      // The first reminder a week after the ticket was made, then weekly.
      if (!family.details[key] && isoDayGap(localDate(m.member.createdAt || ctx.now, ctx.tz), ctx.today) < 7) continue;
      if (!(await this._claimDetail(family.id, key, ctx.today, { mode: 'lt', threshold: addDays(ctx.today, -6) }))) continue;
      await this._note(m.ticket, '<p><strong>Offboarding — Phase II reminder:</strong> this still waits for HR to confirm the timing. Ask HR when the account can be decommissioned, then set the due date.</p>', out);
      done.reminders += 1;
    }
  }

  // ------------------------------------------------------------ park until needed

  /** Park the open, awake tickets of a family until the lead time before its date. */
  async parkFamily(familyId, workspaceId, actor = null) {
    const ws = Number(workspaceId);
    const family = await soft(() => prisma.hrLifecycleFamily.findFirst({ where: { id: Number(familyId), workspaceId: ws } }));
    if (!family) throw new NotFoundError('Family not found');
    if (family.status !== 'open') throw new ConflictError('This family is no longer open');
    const date = dateOnly(family.effectiveDate);
    if (!date) throw new ValidationError('This family has no date to park until');
    const fam = await this._familyTickets(family);
    const out = { warnings: [], created: [] };
    const parked = [];
    for (const m of fam.members) {
      if (m.member.role !== 'child' || m.terminal) continue;
      const did = await this._parkUntilNeeded(m.ticket, family.kind, date, out, { release: true });
      if (did && did !== 'woken') parked.push({ ticketId: m.ticket.id, ref: ticketDisplayRef(m.ticket), title: m.member.title, until: m.ticket.wakeDate, did });
    }
    // The notice follows when it is asleep already (an awake one is somebody's on purpose).
    if (fam.parent && !fam.parentTerminal && fam.parent.parkedUntil) await this._parkUntilNeeded(fam.parent, family.kind, date, out, { whenAwake: 'never' });
    const who = actor?.name || actor?.email || 'an admin';
    const until = parked[0]?.until || null;
    await this._record(ws, {
      ticket: fam.parent,
      c: null,
      plan: { decision: 'park_family', familyId: family.id, noticeType: 'manual' },
      mode: 'manual',
      outcome: 'done',
      familyId: family.id,
      summary: parked.length
        ? `${family.personName}: ${parked.length} ${parked.length === 1 ? 'ticket' : 'tickets'} parked until ${fmtDay(until)} by ${who}`
        : `${family.personName}: nothing to park (already parked, closed, or the lead time has begun)`,
      details: { parked, warnings: out.warnings, person: family.personName },
      actor: actor?.email || who,
    });
    return { familyId: family.id, parked, until, warnings: out.warnings };
  }

  // ------------------------------------------------------------ organise now

  /**
   * Start a family for a notice that arrived before Live (or that the hook
   * missed): tickets that already cover the work are taken in, only the
   * missing children are created. Live only; one family per notice.
   */
  async organise(ticketId, workspaceId, actor = null) {
    const ws = Number(workspaceId);
    if ((await this.getMode(ws)) !== 'live') throw new ConflictError('Switch On/Offboarding to Live first');
    const ticket = await this._loadTicket(ticketId, ws);
    if (!ticket) throw new NotFoundError('Ticket not found in this workspace');
    const tz = await this._timeZone(ws);
    const c = this.classify(ticket, tz);
    if (!c || NOTICE_EFFECT[c.type]?.effect !== 'create') throw new ValidationError('Only a departure or new-hire notice can start a family');
    const key = `${ws}:${ticket.id}`;
    if (this._inFlight.has(key)) throw new ConflictError('This notice is being organised right now');
    this._inFlight.add(key);
    try {
      const already = await soft(() => prisma.hrLifecycleFamily.findFirst({
        where: { workspaceId: ws, parentTicketId: ticket.id }, select: { id: true, status: true, kind: true, _count: { select: { members: true } } },
      }));
      // A family whose children all failed holds nothing: Organise starts it over.
      if (already && isEmptyFamily(already)) {
        await prisma.hrLifecycleFamily.delete({ where: { id: already.id } });
        logger.info(`HR lifecycle: empty family ${already.id} (notice ${ticket.id}) removed so it can be organised again`);
      } else if (already) throw new ConflictError('This notice already has a family');
      const settings = await this.getSettings(ws);
      const plan = await this.plan(ticket, c, settings, tz, { adopt: true });
      if (!['create_family', 'create_family_after_the_fact'].includes(plan.decision)) throw new ConflictError(`${plan.summary || 'Nothing to organise'}`);
      const event = await this.execute(ticket, c, plan, settings, tz, { actor });
      return { familyId: event?.familyId ?? null, outcome: event?.outcome || null, summary: event?.summary || plan.summary, warnings: event?.details?.warnings || [] };
    } finally {
      this._inFlight.delete(key);
    }
  }

  /**
   * Open departure / new-hire notices that have no family yet, each with what
   * Organise would do: the tickets it would take in and the ones it would
   * create. Reads only.
   */
  async candidates(workspaceId) {
    const ws = Number(workspaceId);
    const tz = await this._timeZone(ws);
    const rows = await soft(() => prisma.ticket.findMany({
      where: {
        workspaceId: ws,
        createdAt: { gte: new Date(Date.now() - ADOPT_LOOKBACK_DAYS * 86400e3) },
        requester: { email: { in: [...HR_SENDERS] } },
        OR: [{ subject: { startsWith: 'Departure Notification' } }, { subject: { startsWith: 'New Hire' } }],
      },
      select: {
        id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true, description: true,
        descriptionText: true, status: true, priority: true, dueBy: true, createdAt: true, assignedTechId: true, requesterId: true, parkedUntil: true,
        requester: { select: { email: true, name: true } }, assignedTech: { select: { id: true, name: true } },
      },
      take: 400,
      orderBy: { id: 'desc' },
    }), []) || [];
    if (!rows.length) return [];
    const families = (await soft(() => prisma.hrLifecycleFamily.findMany({
      where: { workspaceId: ws }, select: { parentTicketId: true, kind: true, status: true, personKey: true, employeeId: true, _count: { select: { members: true } } }, take: 2000, orderBy: { id: 'desc' },
    }), []) || []).filter((f) => !isEmptyFamily(f)); // a family with no tickets is "not organised yet"
    const parents = new Set(families.map((f) => f.parentTicketId).filter(Boolean));
    const open = families.filter((f) => f.status === 'open');
    const settings = await this.getSettings(ws);
    const techName = new Map((await this._technicians(ws)).map((t) => [t.id, t.name]));
    let nhTickets = null;
    const seen = new Set();
    const out = [];
    for (const t of rows) {
      if (out.length >= CANDIDATE_LIMIT) break;
      if (parents.has(t.id) || await this._isTerminal(ws, t.status)) continue;
      const c = this.classify(t, tz);
      const fx = c ? NOTICE_EFFECT[c.type] : null;
      if (!fx || fx.effect !== 'create') continue;
      const personKey = normalizePersonName(c.person || '');
      // Newest notice per person and kind (a re-sent notice is the same family).
      const dedupe = `${fx.family}:${c.employeeId || personKey || `t${t.id}`}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      if (open.some((f) => f.kind === fx.family && ((c.employeeId && f.employeeId === String(c.employeeId)) || (personKey && f.personKey === personKey)))) continue;
      if (fx.family === 'onboarding' && !nhTickets) nhTickets = await this._nhTickets(ws);
      const plan = await this.plan(t, c, settings, tz, { adopt: true, nhTickets });
      if (!['create_family', 'create_family_after_the_fact'].includes(plan.decision)) continue;
      out.push({
        ticketId: t.id,
        kind: fx.family,
        personName: c.person || null,
        office: c.office || null,
        effectiveDate: plan.effectiveDate || null,
        afterTheFact: Boolean(plan.afterTheFact),
        noticeDate: c.noticeDate || null,
        parent: { ...this._ticketCard(t), assignee: t.assignedTech ? { id: t.assignedTech.id, name: t.assignedTech.name, photoUrl: null } : null },
        existing: plan.children.filter((x) => x.adoptTicketId).map((x) => ({ title: x.title, ref: x.adoptRef, status: x.adoptStatus, closed: Boolean(x.adoptClosed) })),
        toCreate: plan.children.filter((x) => !x.adoptTicketId).map((x) => ({ title: x.title, dueDate: x.dueDate || null, assignee: x.assigneeTechId ? techName.get(x.assigneeTechId) || null : null })),
      });
    }
    const emails = await this._personEmails(out.map((c) => c.personName));
    for (const c of out) c.personEmail = emails.get(normalizePersonName(c.personName || '')) || null;
    return out.sort((a, b) => String(a.effectiveDate || '9999').localeCompare(String(b.effectiveDate || '9999')));
  }

  // ------------------------------------------------------------ manual action

  /**
   * The open children a switch to after the fact would close: the ones the
   * after-the-fact list does not have. Empty = the switch has nothing to do
   * (the page then hides it, QA 10-09 #1). QA 12-08: in a family made under
   * the new account plan, Phase II is never an extra (a dated Phase II from an
   * early close becomes the HR hold instead, _finishSwitch).
   */
  _afterTheFactExtras(fam, settings, family = null) {
    const keep = new Set((settings.templates?.offboarding_after_fact || []).map((i) => i.key));
    if (family?.details?.accountPlan) keep.add(PHASE2_KEY);
    return fam.members.filter((m) => m.member.role === 'child' && !m.terminal && !keep.has(m.member.templateKey));
  }

  /** One click on the parent: drop the children the after-the-fact list does not have. */
  async switchToAfterTheFact(familyId, workspaceId, actor) {
    const ws = Number(workspaceId);
    const family = await soft(() => prisma.hrLifecycleFamily.findFirst({ where: { id: Number(familyId), workspaceId: ws } }));
    if (!family) throw new NotFoundError('Family not found');
    if (family.kind !== 'offboarding') throw new ValidationError('Only an offboarding family can switch to after the fact');
    if (family.status !== 'open') throw new ConflictError('This family is no longer open');
    if (family.afterTheFact) throw new ConflictError('This family is already after the fact');
    // Everything that can throw on a read happens before the claim, so a failed
    // read never leaves a half switch the page no longer offers.
    const settings = await this.getSettings(ws);
    const fam = await this._familyTickets(family);
    // QA 12-08 review: one switch only (a double click loses the race here and changes nothing).
    const claimed = await prisma.hrLifecycleFamily.updateMany({
      where: { id: family.id, workspaceId: ws, afterTheFact: false, status: 'open' },
      data: { afterTheFact: true, template: 'offboarding_after_fact' },
    });
    if (!claimed.count) throw new ConflictError('This family is already after the fact');
    const out = { warnings: [], created: [] };
    const who = actor?.name || actor?.email || 'an admin';
    const closed = [];
    const by = { ...HR_LIFECYCLE_ACTOR, name: `${who} via Onboarding` };
    // QA 12-08 #1: a family made with one account task gets Phase II in its place
    // (_finishSwitch: Phase II first, then the account task closes, then the
    // marker flips; the account sweep finishes a switch that stopped half-way).
    const combined = family.details?.accountPlan === 'combined';
    for (const m of this._afterTheFactExtras(fam, settings, family)) {
      if (combined && m.member.templateKey === ACCOUNT_KEY) continue;
      try {
        const svc = await this._ticketService();
        await svc.addPrivateNote(m.ticket.id, ws, { bodyHtml: `<p><strong>Switched to after the fact</strong> by ${esc(who)}: the account was handled before the notice, so ${esc(m.member.title || 'this task')} is not needed. Closed by Ticket Pulse.</p>` }, by);
      } catch (err) { out.warnings.push(`Note on ${ticketDisplayRef(m.ticket)} failed: ${err.message}`); }
      if (await this._close(m.ticket, out)) closed.push({ ticketId: m.ticket.id, ref: ticketDisplayRef(m.ticket), title: m.member.title });
    }
    let done = null;
    if (combined) {
      done = await this._finishSwitch({ ...family, afterTheFact: true, template: 'offboarding_after_fact' }, settings, out, { who, by });
      closed.push(...done.closed);
    }
    const phase2 = done?.phase2 || null;
    if (fam.parent) await this._note(fam.parent, this._switchNote(who, closed, done), out);
    await this._record(ws, {
      ticket: fam.parent,
      c: null,
      plan: { decision: 'switch_after_the_fact', familyId: family.id, noticeType: 'manual' },
      mode: 'manual',
      outcome: 'done',
      familyId: family.id,
      summary: `${family.personName}: switched to after the fact by ${who}; closed ${closed.length} ${closed.length === 1 ? 'child' : 'children'}${phase2 ? `; ${phase2.ref} Phase II created, waiting for HR` : ''}${done?.pending ? '; the account part is finished by Ticket Pulse shortly' : ''}`,
      details: { closed, ...(phase2 ? { created: [phase2] } : {}), ...(done?.held ? { held: done.held } : {}), warnings: out.warnings, person: family.personName },
      actor: actor?.email || who,
    });
    return { familyId: family.id, closed, ...(phase2 ? { created: [phase2] } : {}), ...(done?.held ? { held: done.held } : {}), ...(done?.pending ? { pending: true } : {}), warnings: out.warnings };
  }

  /** The parent's note for a switch (by a person, or finished by the sweep). */
  _switchNote(who, closed, done) {
    const lines = [`<p><strong>Switched to after the fact</strong> by ${esc(who)}. Closed: ${closed.length ? esc(closed.map((x) => `${x.ref} (${x.title})`).join(', ')) : 'nothing — no extra children were open'}.</p>`];
    if (done?.phase2) lines.push(`<p><strong>Account:</strong> ${esc(done.phase2.ref)} — ${esc(PHASE2_TITLE)}, no due date. ${esc(PHASE2_HOLD_TEXT)} ${esc(PARENT_WAITS_TEXT)}</p>`);
    if (done?.held) lines.push(`<p><strong>Account:</strong> ${esc(done.held.ref)} (${esc(PHASE2_TITLE)}) now waits for HR to confirm the timing. ${esc(PARENT_WAITS_TEXT)}</p>`);
    if (done?.pending) lines.push('<p><strong>Account:</strong> Phase II is not ready yet; Ticket Pulse finishes this part shortly and notes it here.</p>');
    return lines.join('');
  }

  /**
   * QA 12-08 — the account part of a switch to after the fact, safe to run
   * again and by two runs at once:
   *   1. Phase II exists: created under the family's Phase II claim unless the
   *      family has one (even when the combined task was closed already; not
   *      when the parent is closed). A dated Phase II left by an early close is
   *      turned into the HR hold (no due date, hold note), once.
   *   2. Only then the open combined task is closed with a note.
   *   3. Only when every close worked does the plan marker flip to 'phase2'.
   * A run that stops early (claim held elsewhere, creation failed, a close
   * failed) leaves the marker at 'combined' with afterTheFact set, and
   * accountSweep runs this again. Returns { phase2, held, closed, pending }.
   */
  async _finishSwitch(family, settings, out, { who = 'Ticket Pulse', by = HR_LIFECYCLE_ACTOR } = {}) {
    const ws = family.workspaceId;
    let fam = await this._familyTickets(family);
    const closed = [];
    const phase2Of = (f) => f.members.find((m) => m.member.role === 'child' && m.member.templateKey === PHASE2_KEY) || null;
    let phase2 = null;
    let held = null;
    let gaveUp = false;
    const existing = phase2Of(fam);
    if (existing) {
      if (!existing.terminal && await this._claimDetail(family.id, `phase2Held:${existing.ticket.id}`, localDate(new Date(), await this._timeZone(ws)))) {
        await this._holdPhase2(existing.ticket.id, ws, out, 'Switched to after the fact: this Phase II no longer has a fixed date.');
        held = { ticketId: existing.ticket.id, ref: ticketDisplayRef(existing.ticket) };
      }
    } else if (fam.parent && !fam.parentTerminal) {
      const r = await this._withPhase2Claim(family, out, async (fresh) => {
        fam = fresh;
        return phase2Of(fresh) ? 'exists' : this._addPhase2(family, settings, out);
      });
      if (r.status === 'busy') return { phase2: null, held, closed, pending: true };
      if (r.status === 'gave_up') gaveUp = true;
      else if (r.result === null) return { phase2: null, held, closed, pending: true }; // failed: tried again later
      else if (r.result && typeof r.result === 'object') phase2 = r.result;
    }
    // Phase II could not be made after every try: the combined task stays open as the account's only ticket.
    let allClosed = true;
    if (!gaveUp) {
      for (const m of fam.members) {
        if (m.member.role !== 'child' || m.member.templateKey !== ACCOUNT_KEY || m.terminal) continue;
        const next = phase2 ? `${phase2.ref} (Phase II) replaces it and waits for HR to confirm the timing.` : 'Phase II carries on in its own ticket.';
        if (!(await this._claimDetail(family.id, `switchNoted:${m.ticket.id}`, '1'))) { /* noted by an earlier run */ } else {
          try {
            const svc = await this._ticketService();
            await svc.addPrivateNote(m.ticket.id, ws, { bodyHtml: `<p><strong>Switched to after the fact</strong> by ${esc(who)}: the account was disabled outside Ticket Pulse, so this task is closed; ${esc(next)} Closed by Ticket Pulse.</p>` }, by);
          } catch (err) { out.warnings.push(`Note on ${ticketDisplayRef(m.ticket)} failed: ${err.message}`); }
        }
        if (await this._close(m.ticket, out)) closed.push({ ticketId: m.ticket.id, ref: ticketDisplayRef(m.ticket), title: m.member.title });
        else allClosed = false;
      }
    }
    if (!allClosed) return { phase2, held, closed, pending: true }; // the close is tried again; the marker waits
    await this._mergeDetails(family.id, { accountPlan: 'phase2' });
    return { phase2, held, closed, pending: false };
  }

  /**
   * Create Phase II at most once at a time across runs and instances
   * (details.phase2Claim, an ISO instant; stale after 10 minutes, then the
   * next run may try again) and at most PHASE2_MAX_TRIES times in all
   * (details.phase2Tries). `create(freshFam)` runs only while holding the
   * claim, with the members read again after it was won. Returns
   * { status: 'busy' } | { status: 'gave_up' } | { status: 'done', result }.
   * At the cap: one warning and one parent note, ever.
   */
  async _withPhase2Claim(family, out, create) {
    const row = await soft(() => prisma.hrLifecycleFamily.findUnique({ where: { id: family.id }, select: { details: true } }));
    const tries = Number(row?.details?.phase2Tries) || 0;
    const now = new Date();
    if (tries >= PHASE2_MAX_TRIES) {
      if (await this._claimDetail(family.id, 'phase2GaveUp', now.toISOString())) {
        out.warnings.push(`Phase II not created after ${tries} tries: left for a person`);
        logger.warn(`HR lifecycle: family ${family.id} Phase II not created after ${tries} tries; left for a person`);
        const parent = family.parentTicketId ? await this._loadTicket(family.parentTicketId, family.workspaceId) : null;
        if (parent) await this._note(parent, `<p><strong>Offboarding — account:</strong> Ticket Pulse could not create the Phase II (decommission) ticket after ${tries} tries. Please create it by hand.</p>`, out);
      }
      return { status: 'gave_up' };
    }
    const won = await this._claimDetail(family.id, 'phase2Claim', now.toISOString(), { mode: 'lt', threshold: new Date(now.getTime() - PHASE2_CLAIM_MS).toISOString() });
    if (!won) return { status: 'busy' };
    await this._mergeDetails(family.id, { phase2Tries: tries + 1 });
    const fresh = await this._familyTickets(family);
    return { status: 'done', result: await create(fresh) };
  }

  /** QA 12-08 #1: create the Phase II task of a family switched to after the fact. Returns { ticketId, ref, title }, null (failed) or false (no account row). */
  async _addPhase2(family, settings, out) {
    const ws = family.workspaceId;
    try {
      const notice = await this._loadTicket(family.parentTicketId, ws);
      if (!notice) throw new Error('the parent ticket is gone');
      const tz = await this._timeZone(ws);
      const c = this.classify(notice, tz) || { person: family.personName, office: family.office };
      const person = c.person || family.personName || 'this person';
      const childOf = async (item) => ({
        key: item.key, title: item.title, dueOffsetDays: 0, dueDate: null,
        assigneeTechId: await this._pickAssignee(ws, item, tz),
        groupId: item.groupId || null, categoryId: item.categoryId || null, subcategoryId: item.categoryId ? item.subcategoryId || null : null,
      });
      const kids = [];
      // The after-the-fact list's own decommission row first, then the standard list's.
      await this._planAccount(kids, { afterTheFact: true, settings, ticket: notice, c, person, childOf });
      const child = kids[0];
      if (!child) {
        out.warnings.push('Phase II not created: no account row in the onboarding lists');
        return false; // nothing to create, ever (not a failure to retry)
      }
      const made = await this._makeChild({ ...family, details: { ...(family.details || {}), accountPlan: 'phase2' } }, notice, c, child, {
        familyKind: 'offboarding', effectiveDate: dateOnly(family.effectiveDate), afterTheFact: true, tz, reuseOrphan: true,
      }, out);
      return { ticketId: made.id, ref: made.ref, title: child.title };
    } catch (err) {
      out.warnings.push(`Phase II not created: ${err.message}`);
      return null;
    }
  }

  // ------------------------------------------------------------ reads for the page

  /** Directory e-mail per person name (for their photo), from the requesters we know. One read. */
  async _personEmails(names) {
    const list = [...new Set(names.map((n) => String(n || '').trim()).filter(Boolean))].slice(0, 80);
    if (!list.length) return new Map();
    const rows = await soft(() => prisma.requester.findMany({
      where: { email: { not: null }, OR: list.map((n) => ({ name: { equals: n, mode: 'insensitive' } })) },
      select: { name: true, email: true },
      take: 200,
    }), []) || [];
    const own = (e) => /@bgcengineering\.ca$/i.test(e || '');
    const out = new Map();
    for (const r of rows) {
      const key = normalizePersonName(r.name);
      if (!out.has(key) || (own(r.email) && !own(out.get(key)))) out.set(key, r.email);
    }
    return out;
  }

  _ticketCard(t) {
    if (!t) return null;
    return {
      id: t.id,
      ref: ticketDisplayRef(t),
      // 'ticketpulse' | 'freshservice': the page assigns through the matching route.
      origin: t.origin || null,
      subject: t.subject,
      status: t.status,
      dueBy: t.dueBy || null,
      parkedUntil: t.parkedUntil || null,
      assignee: t.assignedTech ? { id: t.assignedTech.id, name: t.assignedTech.name, photoUrl: t.assignedTech.photoUrl || null } : null,
    };
  }

  async listFamilies(workspaceId, { status = null, kind = null, limit = 100 } = {}) {
    const ws = Number(workspaceId);
    const real = await this._listRealFamilies(ws, { status, kind, limit });
    // 2 Oct 2026 (Vahid: "I don't see anyone under People"): Shadow builds no
    // real families, so People also lists the families Shadow recorded —
    // marked shadow, with the children it would create.
    // Once Live, those people are offered under "Not organised yet" instead.
    const shadow = (await this.getMode(ws)) === 'live' ? [] : await this._shadowFamilies(ws, { status, kind });
    const all = [...real, ...shadow];
    const emails = await this._personEmails(all.map((f) => f.personName));
    for (const f of all) f.personEmail = f.personEmail || emails.get(normalizePersonName(f.personName || '')) || null;
    return all;
  }

  /**
   * Families Shadow recorded (create_family events), one per person and kind,
   * with what later Shadow notices did to them: linked NH tickets, a moved
   * date, a cancellation. Read-only.
   */
  async _shadowFamilies(workspaceId, { status = null, kind = null } = {}) {
    const ws = Number(workspaceId);
    if (status && !['open', 'cancelled'].includes(status)) return [];
    const events = await soft(() => prisma.hrLifecycleEvent.findMany({
      where: { workspaceId: ws, mode: 'observe', createdAt: { gte: new Date(Date.now() - 180 * 86400e3) } },
      orderBy: { id: 'asc' },
      take: 500,
      select: { id: true, ticketId: true, person: true, decision: true, details: true, createdAt: true },
    }), []);
    const creates = events.filter((e) => ['create_family', 'create_family_after_the_fact'].includes(e.decision) && e.details?.plan?.familyKind);
    if (!creates.length) return [];
    // Newest create per person + kind wins (a re-sent notice is a duplicate).
    const byKey = new Map();
    for (const e of creates) {
      const k = `${e.details.plan.familyKind}:${normalizePersonName(e.person || '') || `t${e.ticketId}`}`;
      byKey.set(k, e);
    }
    const techs = await this._technicians(ws);
    const techName = new Map(techs.map((t) => [t.id, t.name]));
    const parentIds = [...byKey.values()].map((e) => e.ticketId).filter(Boolean);
    const parents = parentIds.length ? await soft(() => prisma.ticket.findMany({
      where: { id: { in: parentIds }, workspaceId: ws },
      select: { id: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true, status: true, dueBy: true, parkedUntil: true },
    }), []) : [];
    const parentById = new Map(parents.map((t) => [t.id, t]));
    const out = [];
    for (const e of byKey.values()) {
      const plan = e.details.plan;
      const follow = events.filter((x) => x.details?.plan?.shadowOf === e.id);
      const cancelled = follow.some((x) => x.decision === 'cancel_family');
      const moved = [...follow].reverse().find((x) => x.decision === 'move_dates' && x.details?.plan?.toDate);
      const famStatus = cancelled ? 'cancelled' : 'open';
      if (status && status !== famStatus) continue;
      if (kind && plan.familyKind !== kind) continue;
      const shiftDays = moved && plan.effectiveDate ? Math.round((new Date(moved.details.plan.toDate) - new Date(plan.effectiveDate)) / 86400e3) : 0;
      const children = (plan.children || []).map((c) => ({
        title: c.title,
        dueDate: c.dueDate && shiftDays ? addDays(c.dueDate, shiftDays) : (c.dueDate || null),
        assignee: Array.isArray(c.assigneeTechIds) && c.assigneeTechIds.length > 1
          ? c.assigneeTechIds.map((id) => techName.get(id)).filter(Boolean).join(' or ') || null
          : (c.assigneeTechId ? techName.get(c.assigneeTechId) || null : null),
      }));
      out.push({
        id: `shadow-${e.id}`,
        shadow: true,
        kind: plan.familyKind,
        personName: e.person || null,
        employeeId: e.details?.classification?.employeeId || null,
        office: e.details?.classification?.office || null,
        effectiveDate: moved ? moved.details.plan.toDate : (plan.effectiveDate || plan.parent?.dueDate || null),
        afterTheFact: Boolean(plan.afterTheFact),
        status: famStatus,
        template: plan.template || null,
        createdAt: e.createdAt,
        parent: this._ticketCard(parentById.get(e.ticketId) || null),
        parentAssignee: plan.parent?.assigneeTechId ? techName.get(plan.parent.assigneeTechId) || null : null,
        progress: { done: 0, total: children.length },
        linked: follow.filter((x) => x.decision === 'link_nh').length,
        plannedChildren: children,
        dateMoved: Boolean(moved),
      });
    }
    return out.sort((a, b) => String(a.effectiveDate || '').localeCompare(String(b.effectiveDate || '')));
  }

  async _listRealFamilies(workspaceId, { status = null, kind = null, limit = 100 } = {}) {
    const ws = Number(workspaceId);
    const rows = await soft(() => prisma.hrLifecycleFamily.findMany({
      where: { workspaceId: ws, ...(status ? { status } : {}), ...(kind ? { kind } : {}) },
      orderBy: [{ status: 'desc' }, { effectiveDate: 'asc' }, { id: 'desc' }],
      take: Math.min(Math.max(Number(limit) || 100, 1), 300),
    }), []);
    const out = [];
    for (const f of rows) {
      const fam = await this._familyTickets(f);
      const children = fam.members.filter((m) => m.member.role === 'child');
      const done = children.filter((m) => m.terminal).length;
      let familyStatus = f.status;
      // A family whose parent and children are all closed is closed.
      if (f.status === 'open' && fam.parent && fam.parentTerminal && done === children.length) {
        familyStatus = 'closed';
        await soft(() => prisma.hrLifecycleFamily.update({ where: { id: f.id }, data: { status: 'closed', closedAt: new Date() } }));
      }
      out.push({
        id: f.id,
        kind: f.kind,
        personName: f.personName,
        employeeId: f.employeeId,
        office: f.office,
        effectiveDate: dateOnly(f.effectiveDate),
        afterTheFact: f.afterTheFact,
        status: familyStatus,
        template: f.template,
        createdAt: f.createdAt,
        parent: this._ticketCard(fam.parent),
        progress: { done, total: children.length },
        linked: fam.members.filter((m) => m.member.role === 'linked').length,
        personEmail: f.personEmail || null,
        asleep: children.some((m) => !m.terminal && m.ticket.parkedUntil),
        // Who holds the children (open ones first), each person once.
        assignees: [...new Map([...children.filter((m) => !m.terminal), ...children.filter((m) => m.terminal)]
          .filter((m) => m.ticket.assignedTech).map((m) => [m.ticket.assignedTech.id, { id: m.ticket.assignedTech.id, name: m.ticket.assignedTech.name }])).values()],
      });
    }
    return out;
  }

  async getFamily(familyId, workspaceId) {
    const ws = Number(workspaceId);
    const f = await soft(() => prisma.hrLifecycleFamily.findFirst({ where: { id: Number(familyId), workspaceId: ws } }));
    if (!f) throw new NotFoundError('Family not found');
    const fam = await this._familyTickets(f);
    const events = await soft(() => prisma.hrLifecycleEvent.findMany({ where: { workspaceId: ws, familyId: f.id }, orderBy: { createdAt: 'desc' }, take: 50 }), []);
    const settings = await this.getSettings(ws);
    const canSwitch = f.kind === 'offboarding' && f.status === 'open' && !f.afterTheFact;
    return {
      id: f.id,
      kind: f.kind,
      personName: f.personName,
      employeeId: f.employeeId,
      office: f.office,
      effectiveDate: dateOnly(f.effectiveDate),
      afterTheFact: f.afterTheFact,
      status: f.status,
      template: f.template,
      details: f.details || null,
      createdAt: f.createdAt,
      officeList: f.kind === 'onboarding' ? (this._officeRule(settings, f.office)?.label || 'Any other office') : null,
      // What "Switch to after the fact" would close right now ([] = nothing to switch).
      afterTheFactCloses: canSwitch
        ? this._afterTheFactExtras(fam, settings, f).map((m) => ({ ticketId: m.ticket.id, ref: ticketDisplayRef(m.ticket), title: m.member.title }))
        : [],
      parent: this._ticketCard(fam.parent),
      members: fam.members.map((m) => ({
        role: m.member.role, key: m.member.templateKey, title: m.member.title, dueOffsetDays: m.member.dueOffsetDays, closed: m.terminal, ticket: this._ticketCard(m.ticket),
      })),
      events,
    };
  }

  async listEvents(workspaceId, { limit = 100, familyId = null } = {}) {
    return soft(() => prisma.hrLifecycleEvent.findMany({
      where: { workspaceId: Number(workspaceId), ...(familyId ? { familyId: Number(familyId) } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: Math.min(Math.max(Number(limit) || 100, 1), 500),
    }), []);
  }

  async people(workspaceId) {
    const [technicians, groups, categories] = await Promise.all([this._technicians(workspaceId), this._groups(workspaceId), this._categories(workspaceId)]);
    return { technicians, groups, categories };
  }
}

const hrLifecycleService = new HrLifecycleService();
export { HrLifecycleService, localDate };
export default hrLifecycleService;
